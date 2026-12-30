// SPDX-License-Identifier: AGPL-3.0-only
//
// Discovery and admission are one answer: every read and every command is asked of its real door
// by callers holding each key it asks about, at each scope, and `reachableBy` must list it to
// exactly the callers the door admits.
// The keys are the ones the call asks the database about while it is judged, and the ones its row
// and its discovery rule name, so a handler that starts asking another key is seen here. A read
// is served whole (`serveUnaudited`). A write is prepared (`prepareCommand`), and one whose
// handler asks more than its door is handed to its handler too (`HANDLED`).
// A target, a lease or a gate is this world's one client or task: the statement that finds which
// is answered here (`FOUND`), and the grant is then asked of the real database.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  COMMAND_SURFACE,
  buildCatalogue,
  reachableBy,
  type CommandDeclaration,
  type CommandName,
  type HeldGrant,
} from '../../packages/core-wire/src/index.ts';
import type { TenantQuery } from '../../packages/core-records/src/tenancy/database.ts';
import { handleCommand } from '../../packages/core-commands/src/commands/handlers.ts';
import { prepareCommand } from '../../packages/core-commands/src/commands/prepare.ts';
import { AGENT_OPERATIONS } from '../../packages/core-commands/src/commands/agent-operations.ts';
import { isReadName } from '../../packages/core-commands/src/reads/catalogue.ts';
import { serveUnaudited } from '../../packages/core-commands/src/reads/dispatch.ts';
import type { ReadRequest } from '../../packages/core-commands/src/reads/requests.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { readBodies, voicePageFound, writeBody } from './discovery-matches-admission.bodies.ts';
import {
  createWorld,
  holding,
  revisionOf,
  scopeId,
  taskFor,
  type Body,
  type Standing,
  type World,
} from './discovery-matches-admission.world.ts';

const ROWS = buildCatalogue([]);
const KINDS = ['business', 'party', 'record'] as const;
/** A key no call here asks by name: what a caller with some other grant holds. */
const UNRELATED = 'export:read';

/** Reads whose record this world does not hold: NOT_FOUND to a member is past the door. */
const NOT_HELD: ReadonlySet<string> = new Set([
  'automation.history',
  'chat.messages',
  'docs.page',
  'form.get',
  'live_correction.read',
  'live_correction.receipts',
  'privacy.draft_breach_notices',
  'review.picture',
  'review.read',
  'task.receipt',
]);
/** The ones of those that answer a person outside the business on the same grant as a member. */
const OUTSIDERS_TOO: ReadonlySet<string> = new Set([
  'automation.history',
  'docs.page',
  'form.get',
  'privacy.draft_breach_notices',
]);

/** Writes whose handler asks a key, or a standing, that their door does not. */
const HANDLED: ReadonlySet<string> = new Set([
  'client.set_ai_permission',
  'live_correction.request',
  'model.call',
  'onboarding.start',
  'reference.remove',
  'review.record_run_review',
  'run.child_handback',
  'run.delegate_child',
  'run.end',
  'task.cancel',
  'task.duplicate',
  'task.propose',
  'task.restart',
  'task.take_launch',
  'time.log',
  'time.start',
  'voice_review.feedback',
  'voice_review.finish',
  'voice_review.request_refinement',
  'voice_review.verdict',
]);

type Refusable = { readonly refusal?: { readonly code: string } } | { readonly code?: string };
const codeOf = (outcome: unknown): string | undefined => {
  const { refusal, code } = outcome as { refusal?: { code: string } } & { code?: string };
  return refusal?.code ?? ('refused' in (outcome as Refusable) ? code : undefined);
};

/** The rows a call's target resolves to, by the statement that looks: the client, or the task. */
const FOUND = (world: World, task: string, revoked: HeldGrant['scope']) =>
  [
    [/^\s*select run\.task_id as id\s+from public\.(?:reservations res|gates g)\s/u, { id: task }],
    [/^\s*select (?:l\.)?task_id from public\.(?:leases|attempts att)\s/u, { task_id: task }],
    [/scope_kind as kind, \w*scope_id as id from public\.(?:grants|delegations)/u, revoked],
    [
      /as kind[\s\S]*from public\.(?:live_corrections|review|onboarding_steps)/u,
      { kind: 'party', id: world.client },
    ],
    [/join public\.review_revisions v[\s\S]*anchor/u, { kind: 'party', id: world.client }],
    [/join public\.login_provisions p[\s\S]*as held/u, { held: true }],
    ...voicePageFound(world.client),
  ] as const;

/** `tx`, its lookups of a target answered, and every key a statement asks about kept. */
function watched(
  tx: TenantQuery,
  found: ReturnType<typeof FOUND>,
  asked: Set<string>,
): TenantQuery {
  const query = async (sql: string, params?: readonly unknown[]): Promise<unknown> => {
    if (/e\.collection = \$1\s+and e\.action = \$2/u.test(sql)) {
      asked.add(`${String(params?.[0])}:${String(params?.[1])}`);
    }
    const answer = found.find(([looks]) => looks.test(sql));
    return answer === undefined ? await tx.query(sql, params as never) : [answer[1]];
  };
  return Object.create(tx, { query: { value: query } }) as TenantQuery;
}

interface Caller {
  readonly standing: Standing;
  readonly grants: readonly HeldGrant[];
}

const said = ({ standing, grants }: Caller): string =>
  `${standing} holding ${grants.map((one) => `${one.key} at ${one.scope.kind}`).join(' and ') || 'nothing'}`;

describe('an agent is listed what its own operation asks', () => {
  it('a call over the whole business needs a business-wide key; every other is answered on its one task', () => {
    const wrong = [...AGENT_OPERATIONS].flatMap(([name, { authority }]) => {
      if (authority === 'decision') return [];
      const row = COMMAND_SURFACE.find((one) => one.name === name) as CommandDeclaration;
      const listed = reachableBy(ROWS, {
        kind: 'agent',
        grants: [
          {
            key: `${row.collection}:${row.action}`,
            scope: { kind: 'record', id: 'its task' },
          },
        ],
      }).some((one) => one.command === name);
      return listed === (authority !== 'business') ? [] : [`${name} (${authority})`];
    });
    expect(wrong).toEqual([]);
  });
});

async function readAdmits(world: World, tx: TenantQuery, name: CommandName, standing: Standing) {
  const session = world.sessions[standing];
  for (const body of readBodies(world, standing, name)) {
    const request = { ...body, read: name } as unknown as ReadRequest;
    // eslint-disable-next-line no-await-in-loop -- one read after another, on one transaction
    const code = codeOf((await serveUnaudited(tx, session, request)).outcome);
    const absent = NOT_HELD.has(name) && (standing !== 'outsider' || OUTSIDERS_TOO.has(name));
    if (code !== 'SCOPE_NOT_GRANTED' && (code !== 'NOT_FOUND' || absent)) return true;
  }
  return false;
}

async function writeAdmits(
  world: World,
  tx: TenantQuery,
  row: CommandDeclaration,
  standing: Standing,
) {
  const session = world.sessions[standing];
  const body: Body = { ...writeBody(world, standing, row), command: row.name };
  const request =
    row.name === 'task.propose'
      ? { ...body, expectedRevision: await revisionOf(tx, world.task) }
      : body;
  const prepared = await prepareCommand(tx, session, 'api', request as never, row);
  if (codeOf(prepared) === 'SCOPE_NOT_GRANTED') return false;
  if (!HANDLED.has(row.name)) return true;
  const context =
    'refusal' in prepared
      ? { session, declaration: row, entryPoint: 'api', target: undefined }
      : prepared;
  const code = codeOf(await handleCommand(tx, context as never, request as never));
  // A body its row refuses proves nothing of the handler, unless the handler refuses it first.
  if ('refusal' in prepared && code !== 'SCOPE_NOT_GRANTED') {
    throw new Error(`${row.name}: its body was refused ${String(codeOf(prepared))}`);
  }
  return code !== 'SCOPE_NOT_GRANTED' && code !== 'NOT_FOUND';
}

/** Whether the real door admits the caller, keeping each key it asked about in `asked`. */
async function admits(world: World, row: CommandDeclaration, caller: Caller, asked: Set<string>) {
  const session = world.sessions[caller.standing];
  const task = taskFor(world, row.name);
  const revocable = /^(?:grant|delegation)\.revoke$/u.test(row.name) ? KINDS : KINDS.slice(0, 1);
  for (const kind of revocable) {
    const found = FOUND(world, task, { kind, id: scopeId(world, kind, task) });
    // eslint-disable-next-line no-await-in-loop -- one caller after another, on one connection
    const admitted = await holding(world, session, caller.grants, async (tx) => {
      const on = watched(tx, found, asked);
      return isReadName(row.name)
        ? await readAdmits(world, on, row.name, caller.standing)
        : await writeAdmits(world, on, row, caller.standing);
    });
    if (admitted) return true;
  }
  return false;
}

/** Callers holding nothing, one key at each scope, and every key with one narrowed or absent. */
function callersOf(
  world: World,
  row: CommandDeclaration,
  standing: Standing,
  keys: readonly string[],
) {
  const task = taskFor(world, row.name);
  const held = (key: string, kind: (typeof KINDS)[number]): HeldGrant => ({
    key,
    scope: { kind, id: scopeId(world, kind, task) },
  });
  const wide = keys.map((key) => held(key, 'business'));
  const sets = [
    [],
    ...[...keys, UNRELATED].flatMap((key) => KINDS.map((kind) => [held(key, kind)])),
    ...(keys.length < 2
      ? []
      : [
          wide,
          ...keys.flatMap((key) => {
            const rest = wide.filter((one) => one.key !== key);
            return [rest, [...rest, held(key, 'party')], [...rest, held(key, 'record')]];
          }),
        ]),
  ];
  return sets.map((grants): Caller => ({ standing, grants }));
}

/** Every caller whose listing and admission differ for one call, as plain lines. */
async function differences(world: World, row: CommandDeclaration): Promise<readonly string[]> {
  const listing = ROWS.find((one) => one.command === row.name);
  const named = (['member', 'outsider', 'agent'] as const)
    .flatMap((caller) => listing?.discovery[caller] ?? [])
    .flat()
    .flatMap((need) => (need.key === null ? [] : [need.key]));
  const wrong: string[] = [];
  for (const standing of ['owner', 'admin', 'member', 'outsider'] as const) {
    const asked = new Set<string>([...(listing?.authority ?? []), ...named]);
    const done = new Set<string>();
    // Asked again while the call keeps asking about a key no caller has held yet.
    for (let size = -1; size !== asked.size;) {
      size = asked.size;
      for (const caller of callersOf(world, row, standing, [...asked])) {
        if (done.has(said(caller))) continue;
        done.add(said(caller));
        // eslint-disable-next-line no-await-in-loop -- one caller after another
        const admitted = await admits(world, row, caller, asked);
        const listed = reachableBy(ROWS, {
          kind: 'person',
          member: standing !== 'outsider',
          role: world.sessions[standing].roleKey,
          grants: caller.grants,
        }).some((one) => one.command === row.name);
        if (listed === admitted) continue;
        wrong.push(`${said(caller)}: ${admitted ? 'admitted, not listed' : 'listed, refused'}`);
      }
    }
  }
  return wrong;
}

describe.skipIf(databaseUrlFromEnvironment() === undefined)(
  'a person is listed exactly the calls their grants are admitted for',
  () => {
    let world: World;
    beforeAll(async () => {
      // The keys a stored decision is verified under, as a deployment's environment holds them.
      process.env['GATE_SIGNING_KEY_ID'] = 'discovery@1';
      process.env['GATE_SIGNING_SECRET'] = randomUUID();
      world = await createWorld();
    }, 120_000);
    afterAll(async () => {
      await world?.db.drop();
    });

    it.each(COMMAND_SURFACE.map((row) => [row.name, row] as const))(
      '%s',
      async (_name, row) => {
        expect(await differences(world, row)).toEqual([]);
      },
      60_000,
    );
  },
);
