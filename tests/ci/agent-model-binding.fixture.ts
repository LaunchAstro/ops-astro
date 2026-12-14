// SPDX-License-Identifier: AGPL-3.0-only

import { runAgentModelBinding } from '../../scripts/ops/agent-model-binding.ts';
import { payloadDigest } from '../../packages/core-digest/src/index.ts';
import { auditPayloadDigest } from '../../packages/core-commands/src/commands/audit-digest.ts';
import type { World } from './agent-login.fixture.ts';

export const bindArgs = (agent: string, provider = 'claude'): string[] => [
  'bind',
  '--agent',
  agent,
  '--provider',
  provider,
];

interface BindingRow {
  readonly provider: string | null;
  readonly operator_person_id: string;
}
interface StoredBindingAudit {
  readonly actor_id: string;
  readonly person_id: string;
  readonly payload_digest: string;
  readonly attempted: null;
}
/** A stored event plus the declaration's unkeyed digest its keyed fingerprint matched. */
interface BindingAudit extends StoredBindingAudit {
  readonly declared: string;
}

export const bindingOf = async (world: World, agent: string): Promise<readonly BindingRow[]> =>
  await world.db.admin.execute<BindingRow>(
    'select provider, operator_person_id from public.agent_model_bindings where business_id = $1 and agent_actor_id = $2',
    [world.alpha, agent],
  );

/**
 * The applied binding events for this agent, oldest first. Audit rows store the fingerprint keyed
 * by business, acting actor and command (auditPayloadDigest), so each row is matched against the
 * keyed form of every declaration this agent could have had.
 */
export async function bindingAudit(world: World, agent: string): Promise<readonly BindingAudit[]> {
  const rows = await world.db.admin.execute<StoredBindingAudit>(
    `select e.actor_id, a.person_id, e.payload_digest, e.attempted from public.audit_events e
       join public.actors a on a.business_id = e.business_id and a.id = e.actor_id
      where e.business_id = $1 and e.command = 'agent.model_binding' order by e.seq`,
    [world.alpha],
  );
  const declarations = ['claude', 'chatgpt', null].map((provider) =>
    payloadDigest({ agentActorId: agent, provider }),
  );
  return rows.flatMap((row) => {
    const declared = declarations.find(
      (digest) =>
        auditPayloadDigest(world.alpha, {
          actorId: row.actor_id,
          command: 'agent.model_binding',
          outcome: 'applied',
          payloadDigest: digest,
        }) === row.payload_digest,
    );
    return declared === undefined ? [] : [{ ...row, declared }];
  });
}

export async function runBinding(
  world: World,
  args: readonly string[],
  options: {
    readonly env?: Readonly<Record<string, string>>;
    readonly at?: (point: string) => Promise<void>;
  } = {},
): Promise<{ status: 0 | 1; lines: string[]; printed: string }> {
  const result = await runAgentModelBinding({ ...world.env, ...options.env }, args, {
    at: options.at,
  });
  return { ...result, printed: result.lines.join('\n') };
}

const nothing = (): void => {};

export function latch(): { promise: Promise<void>; release: () => void } {
  let release = nothing;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}
