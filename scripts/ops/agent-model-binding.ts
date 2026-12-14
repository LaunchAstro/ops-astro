// SPDX-License-Identifier: AGPL-3.0-only

import { parseArgs } from 'node:util';
import type { Context } from 'hono';
import { createSupabaseVerifier, keySetUrlFor } from '../../apps/api/auth/supabase.ts';
import {
  advisoryLock,
  connect,
  connectAsAdmin,
  lockAccess,
  recordAuthenticationAttempt,
  type AdminConnection,
  type Database,
  type Session,
  type TenantQuery,
  type VerifiedSubject,
} from '../../packages/core-records/src/index.ts';
import { sessionEndedHeld } from '../../packages/core-records/src/identity/sessions.ts';
import { checkDeferred } from '../../packages/core-records/src/tenancy/deadline.ts';
import { payloadDigest } from '../../packages/core-digest/src/index.ts';
import { writeAuditEvent } from '../../packages/core-commands/src/commands/audit.ts';
import { holdOperatorGrants, operatorStillStanding } from './operator-authority.ts';
import { requireOperator, type Gate } from './operator.ts';
import { databaseProject, projectRefs, Refusal } from './staging-reset.ts';

type Environment = Readonly<Record<string, string | undefined>>;
export interface ModelBindingInput {
  readonly agentId: string;
  readonly provider: 'claude' | 'chatgpt' | null;
}

const OPTIONS = {
  agent: { type: 'string' },
  provider: { type: 'string' },
  production: { type: 'boolean' },
} as const;
const USAGE = 'bind --agent <actor id> --provider claude|chatgpt, or revoke --agent <actor id>';
const TLS_MODES: ReadonlySet<string> = new Set(['require', 'verify-ca', 'verify-full']);
const NO_LONGER = 'no longer the operator: the sign-in, session or operations:manage grant ended';
const WINDOW_MS = 5000;

/** Validate the same project and TLS boundary as agent-login, without a provider admin key. */
function oneProject(env: Environment, production: boolean): void {
  const { own, other, ref, otherRef } = projectRefs(env, production);
  for (const name of ['DATABASE_ADMIN_URL', 'DATABASE_URL']) {
    const value = env[name] ?? '';
    const project = databaseProject(name, value);
    if (project === otherRef) throw new Refusal(`${name} reaches ${other}'s project`);
    if (project !== ref) throw new Refusal(`${name} is not ${own}'s project`);
    const query = new URL(value).searchParams;
    const modes = query.getAll('sslmode');
    if (modes.length !== 1 || !TLS_MODES.has(modes[0] ?? '') || query.has('ssl'))
      throw new Refusal(`${name} does not require TLS`);
  }
  const issuer = URL.parse(env['GOTRUE_URL'] ?? '');
  const local = issuer?.protocol === 'http:' && issuer.hostname === '127.0.0.1';
  const project = /^([a-z]{20})\.supabase\.co$/u.exec(issuer?.hostname ?? '')?.[1];
  if (local && !production) return;
  if (issuer?.protocol !== 'https:' || issuer.pathname !== '/auth/v1' || project !== ref)
    throw new Refusal(`GOTRUE_URL is not ${own}'s project`);
}

/** No caller-supplied operator or other provider spelling reaches the database. */
export function modelBindingInput(env: Environment, args: readonly string[]): ModelBindingInput {
  let parsed;
  try {
    parsed = parseArgs({ args: [...args], allowPositionals: true, options: OPTIONS });
  } catch {
    throw new Refusal(USAGE);
  }
  const { positionals, values } = parsed;
  const [act] = positionals;
  if (positionals.length !== 1 || (act !== 'bind' && act !== 'revoke')) throw new Refusal(USAGE);
  const agentId = values.agent ?? '';
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(agentId))
    throw new Refusal('--agent is not an actor id');
  if (act === 'revoke' && values.provider !== undefined) throw new Refusal(USAGE);
  const provider = act === 'revoke' ? null : values.provider;
  if (provider !== null && provider !== 'claude' && provider !== 'chatgpt')
    throw new Refusal(USAGE);
  oneProject(env, values.production === true);
  return { agentId: agentId.toLowerCase(), provider };
}

function reached(env: Environment): Environment {
  if (Reflect.get(globalThis, Symbol.for('ops-astro.test.plaintext-at-loopback')) !== true)
    return env;
  const plain = { ...env };
  for (const name of ['DATABASE_ADMIN_URL', 'DATABASE_URL']) {
    const url = new URL(plain[name] ?? '');
    url.searchParams.set('sslmode', 'disable');
    plain[name] = url.toString();
  }
  return plain;
}

/** The verifier has no mutations; a late network answer cannot resume a refused act. */
async function beforeDeadline<T>(pending: Promise<T>, deadline: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      pending,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new Refusal('the operator check exceeded its deadline')),
          Math.max(0, deadline - Date.now()),
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function verifierFor(env: Environment) {
  const issuer = env['GOTRUE_URL'] ?? '';
  const keySetUrl = keySetUrlFor(env['SUPABASE_KEY_SET_URL'] ?? '', issuer) ?? '';
  const verify = createSupabaseVerifier({ issuer, keySetUrl });
  return async (deadline: number) => {
    const bearer = `Bearer ${env['OPS_ASTRO_TOKEN'] ?? ''}`;
    const header = (name: string): string | undefined =>
      name.toLowerCase() === 'authorization' ? bearer : undefined;
    const presented = await beforeDeadline(
      verify({ header } as unknown as Context['req']),
      deadline,
    );
    if (typeof presented !== 'object') throw new Refusal(NO_LONGER);
    return presented;
  };
}

function stopped(error: unknown): string {
  if (error instanceof Refusal) return error.message;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' && /^[0-9A-Z]{5}$/u.test(code)
    ? `the act stopped (${code})`
    : 'the act stopped';
}

type Admitted = Extract<Gate, { ok: true }>;
type At = (point: string) => Promise<void>;
interface Run {
  readonly input: ModelBindingInput;
  readonly gate: Admitted;
  readonly admin: AdminConnection;
  readonly runtime: Database;
  readonly deadline: number;
  readonly verify: (deadline: number) => Promise<VerifiedSubject>;
  readonly at: At;
}
const ROLLBACK = Symbol('operator authority rollback');
const NOTHING: At = () => Promise.resolve();

async function judge(run: Run, tx: TenantQuery, held: Session): Promise<VerifiedSubject> {
  const presented = await run.verify(run.deadline);
  if ((await operatorStillStanding(tx, held, presented)) === undefined)
    throw new Refusal(NO_LONGER);
  return presented;
}

/** Binding, domain audit and successful sign-in are one administrative commit. */
async function writeBinding(
  tx: TenantQuery,
  input: ModelBindingInput,
  operator: Session,
  presented: VerifiedSubject,
): Promise<void> {
  await tx.query(
    `insert into public.agent_model_bindings
       (business_id, agent_actor_id, provider, operator_person_id, updated_at)
     values ($1, $2, $3, $4, clock_timestamp())
     on conflict (business_id, agent_actor_id) do update
       set provider = excluded.provider, operator_person_id = excluded.operator_person_id,
           updated_at = excluded.updated_at`,
    [tx.businessId, input.agentId, input.provider, operator.personId],
  );
  const change = { agentActorId: input.agentId, provider: input.provider };
  await writeAuditEvent(tx, {
    actorId: operator.actorId,
    command: 'agent.model_binding',
    outcome: 'applied',
    payloadDigest: payloadDigest(change),
  });
  await recordAuthenticationAttempt(tx, {
    owner: 'person_login',
    presented,
    outcome: 'resolved',
    loginId: operator.loginId,
    actorId: operator.actorId,
    personId: operator.personId,
  });
}

async function administrative(run: Run, authority: TenantQuery, operator: Session): Promise<void> {
  await run.admin.transaction(
    async (execute) => {
      const businessId = run.gate.operator.businessId;
      const tx = { businessId, query: execute };
      await execute("select set_config('app.business_id', $1, true)", [businessId]);
      await advisoryLock(tx, `agent-model-binding:${businessId}:${run.input.agentId}`);
      // FOR SHARE also serialises agent-login stop's FOR NO KEY UPDATE; no login advisory is needed.
      const [agent] = await execute<{ kind: string; active: boolean }>(
        'select kind, active from public.actors where business_id = $1 and id = $2 for share',
        [businessId, run.input.agentId],
      );
      if (agent?.kind !== 'agent' || !agent.active)
        throw new Refusal('--agent is not an active agent of this business');
      await run.at('target-held');
      await advisoryLock(tx, businessId.toLowerCase());
      await run.at('chain-held');
      // Endings take chain then session. Holding the session before A's chain could deadlock.
      const presented = await run.verify(run.deadline);
      if (await sessionEndedHeld(authority, presented)) throw new Refusal(NO_LONGER);
      await judge(run, authority, operator);
      await writeBinding(tx, run.input, operator, presented);
      await run.at('written');
      await judge(run, authority, operator);
      if (Date.now() >= run.deadline) throw new Refusal('the binding act exceeded its deadline');
      // The deferred checks are this transaction's last statement before COMMIT, as a deadline's
      // business transaction ends (deadline.ts), so no commit-time trigger fires early.
      await checkDeferred(execute);
    },
    { deadline: run.deadline },
  );
}

async function applyBinding(run: Run): Promise<void> {
  let committed = false;
  try {
    await run.runtime.withBusiness(
      run.gate.operator.businessId,
      async (tx) => {
        // R takes access before grants; A then takes binding, actor and chain before R's session keys.
        await lockAccess(tx);
        const presented = await run.verify(run.deadline);
        const operator = await holdOperatorGrants(tx, run.gate.operator.personId, presented);
        if (operator === undefined) throw new Refusal(NO_LONGER);
        await run.at('authority-held');
        await administrative(run, tx, operator);
        committed = true;
        // A committed. R must release its holds by rollback, with no late commit checks or refusal.
        throw ROLLBACK;
      },
      { deadline: run.deadline },
    );
  } catch (error) {
    if (error !== ROLLBACK && !committed) throw error;
  }
}

/** The operator CLI entry point; test hooks only stop or delay an ordinary transaction. */
export async function runAgentModelBinding(
  environment: Environment,
  args: readonly string[],
  options: { readonly at?: At | undefined } = {},
): Promise<{ status: 0 | 1; lines: string[] }> {
  let admin: AdminConnection | undefined;
  let runtime: Database | undefined;
  try {
    const input = modelBindingInput(environment, args);
    const env = reached(environment);
    const gate = await beforeDeadline(requireOperator(env), Date.now() + WINDOW_MS);
    if (!gate.ok) return { status: 1, lines: [`agent-model-binding: refused: ${gate.reason}`] };
    admin = connectAsAdmin(env['DATABASE_ADMIN_URL'] ?? '', { source: 'admin' });
    runtime = connect(env['DATABASE_URL'] ?? '', { source: 'runtime' });
    await applyBinding({
      input,
      gate,
      admin,
      runtime,
      deadline: Date.now() + WINDOW_MS,
      verify: verifierFor(env),
      at: options.at ?? NOTHING,
    });
    return {
      status: 0,
      lines: [
        `agent-model-binding: agent ${input.agentId}; provider ${input.provider ?? 'revoked'}.`,
        "This is the operator's declaration, not proof of the model behind a bearer. Use one identity per provider.",
      ],
    };
  } catch (error) {
    return {
      status: 1,
      lines: [`agent-model-binding: refused: ${stopped(error)}. Nothing was changed.`],
    };
  } finally {
    // Cleanup cannot turn an acknowledged administrative commit into a reported refusal.
    await Promise.all([admin?.close().catch(() => {}), runtime?.close().catch(() => {})]);
  }
}
