// SPDX-License-Identifier: AGPL-3.0-only

import { runAgentModelBinding } from '../../scripts/ops/agent-model-binding.ts';
import { payloadDigest } from '../../packages/core-digest/src/index.ts';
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
interface BindingAudit {
  readonly actor_id: string;
  readonly person_id: string;
  readonly payload_digest: string;
  readonly attempted: null;
}

export const bindingOf = async (world: World, agent: string): Promise<readonly BindingRow[]> =>
  await world.db.admin.execute<BindingRow>(
    'select provider, operator_person_id from public.agent_model_bindings where business_id = $1 and agent_actor_id = $2',
    [world.alpha, agent],
  );

export const bindingAudit = async (world: World, agent: string): Promise<readonly BindingAudit[]> =>
  await world.db.admin.execute<BindingAudit>(
    `select e.actor_id, a.person_id, e.payload_digest, e.attempted from public.audit_events e
       join public.actors a on a.business_id = e.business_id and a.id = e.actor_id
      where e.business_id = $1 and e.command = 'agent.model_binding'
        and e.payload_digest = any($2::text[]) order by e.seq`,
    [
      world.alpha,
      ['claude', 'chatgpt', null].map((provider) =>
        payloadDigest({ agentActorId: agent, provider }),
      ),
    ],
  );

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
