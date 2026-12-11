// SPDX-License-Identifier: AGPL-3.0-only

import {
  checkDelegatedAuthority,
  type TenantQuery,
  type AgentSession,
  type Delegation,
} from '../../../core-records/src/index.ts';
import type { Capability } from '../../../core-wire/src/index.ts';
import { businessKeyOf, type AgentCapabilities } from '../reads/capabilities.ts';
import { readQueue } from '../reads/queue.ts';
import type { AgentCall, NoOperands } from './agent-call.ts';
import { serveDelegated } from './agent-last-check.ts';
import type { JudgedLast } from './outcome.ts';
import type { CommandRefusal } from './refusal.ts';

/** The delegation's pairs still covered by the person's grants, read at this clock. */
export async function capabilitiesOf(
  tx: TenantQuery,
  session: AgentSession,
  held: Delegation,
): Promise<AgentCapabilities> {
  const grants: Capability[] = [];
  for (const collection of held.collections) {
    for (const action of held.actions) {
      // Sequential: one transaction, one connection.
      // oxlint-disable-next-line no-await-in-loop
      const reach = await checkDelegatedAuthority(tx, held, {
        collection,
        action,
        scope: held.purposeScope,
      });
      if (reach.ok) grants.push({ collection, action });
    }
  }
  return {
    agentActorId: session.actorId,
    businessKey: await businessKeyOf(tx),
    purposeScope: held.purposeScope,
    grants,
  };
}

/** A queue claims nothing and is projected again after the identity waits. */
export async function serveQueue(tx: TenantQuery, { session }: AgentCall): Promise<JudgedLast> {
  const detail = { queue: await readQueue(tx, session.actorId) };
  return {
    recordId: null,
    revision: null,
    detail,
    lastCheck: async (): Promise<CommandRefusal | undefined> => {
      detail.queue = await readQueue(tx, session.actorId);
      // oxlint-disable-next-line unicorn/no-useless-undefined -- lastCheck resolves a refusal or undefined, never void
      return undefined;
    },
  };
}

/** A surviving read grant must not report a write that expired in the last wait. */
const capabilitiesServe = serveDelegated<NoOperands>(
  async (tx, { session }, _operands, delegation) => {
    const detail = { ...(await capabilitiesOf(tx, session, delegation)) };
    return {
      recordId: null,
      revision: null,
      detail,
      lastCheck: async (): Promise<CommandRefusal | undefined> => {
        Object.assign(detail, await capabilitiesOf(tx, session, delegation));
        // oxlint-disable-next-line unicorn/no-useless-undefined -- lastCheck resolves a refusal or undefined, never void
        return undefined;
      },
    };
  },
  'purpose',
);

export async function serveCapabilities(
  tx: TenantQuery,
  call: AgentCall,
  operands: NoOperands,
  delegation: Delegation,
): Promise<JudgedLast> {
  return await capabilitiesServe(tx, call, operands, delegation);
}
