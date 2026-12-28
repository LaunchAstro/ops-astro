// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: Four eyes counts an agent credential's agent as the person's who issued it: they are refused the gate on what it proposed and raised no decision item, also once the credential is revoked and the task handed on, and while its agent holds the task; another person decides.
//
// Four eyes counts an agent's work as its owner's, and an agent credential's
// agent as the person's who issued it. P issues a credential, and its agent
// proposes on a task. P is refused the gate and raised no decision item for
// it, also once the credential is revoked and once the task is handed on. So
// is P while the credential's agent holds the task, whoever proposed. Anyone
// who neither issued it nor holds the task decides.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { executeCredentialCommand } from '../../packages/core-commands/src/commands/credential-envelope.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { codeOf, detailOf, type Decider } from './agent-fixture.ts';
import { grantTo } from './fixture.ts';
import {
  aiWorld,
  assign,
  created,
  decide,
  directsEvery,
  offeredTo,
  revisionOf,
  type AiWorld,
  type Gate,
} from './ai-assign-world.ts';

const APPLIED = 'not-a-refusal';
const DAY_MS = 86_400_000;

const serverUrl = databaseUrlFromEnvironment();

let w: AiWorld;
/** A third person with decide: issues nothing and holds nothing here. */
let r: Decider;
beforeAll(async () => {
  if (serverUrl === undefined) return;
  w = await aiWorld('foureyesissuer');
  await w.world.db.app.withBusiness(w.world.business, async (tx) => {
    await grantTo(tx, w.p, 'write', undefined, false, 'credential');
  });
  r = await w.world.decider('r');
  await directsEvery(w, w.p);
}, 180_000);
afterAll(async () => {
  await w?.world.drop();
});

interface Key {
  readonly credentialId: string;
  readonly agentActorId: string;
  readonly credential: string;
}

/** A credential P issues for task read and write. */
async function issued(): Promise<Key> {
  const detail = detailOf(
    await w.world.asPerson(w.p, {
      command: 'credential.issue',
      operationId: randomUUID(),
      scope: [
        { collection: 'task', action: 'read' },
        { collection: 'task', action: 'write' },
      ],
      expiresAt: new Date(Date.now() + 30 * DAY_MS).toISOString(),
      purpose: 'the command line on a laptop',
    }),
  );
  const credentialId = String(detail['credentialId']);
  const [row] = await w.world.db.admin.execute<{ agent: string; owner: string | null }>(
    `select c.agent_actor_id::text as agent, a.owner_person_id::text as owner
       from public.agent_credentials c
       join public.actors a on a.business_id = c.business_id and a.id = c.agent_actor_id
      where c.id = $1`,
    [credentialId],
  );
  // The world as a credential leaves it: the agent names no owner.
  expect(row?.owner).toBeNull();
  return {
    credentialId,
    agentActorId: String(row?.agent),
    credential: String(detail['credential']),
  };
}

const proposal = async (taskId: string) => ({
  command: 'task.propose' as const,
  operationId: randomUUID(),
  recordId: taskId,
  expectedRevision: await revisionOf(w, taskId),
  purpose: `gate_${randomUUID().slice(0, 8)}`,
  maximumMinor: 3_000,
  currency: 'AUD',
  payload: { instruction: 'draft a reply' },
  step: { kind: 'compose', payload: {} },
});

/** The gate on what the credential's agent proposed on `taskId`. */
async function proposedWith(key: Key, taskId: string): Promise<Gate> {
  const answer = await executeCredentialCommand(
    w.world.db.app,
    w.world.business,
    { credential: key.credential, now: new Date() },
    await proposal(taskId),
  );
  const gate = detailOf(answer as never);
  expect(gate, JSON.stringify(answer)).toHaveProperty('gateId');
  return { gateId: String(gate['gateId']), versionId: String(gate['versionId']) };
}

/** P is offered nothing and refused; `other` is offered the gate and decides it. */
async function onlyAnother(gate: Gate, other: Decider): Promise<void> {
  const offered = await offeredTo(w, gate.gateId);
  expect(offered).not.toContain(w.p.personId);
  expect(offered).toContain(other.personId);
  expect(await decide(w, w.p, gate)).toBe('FOUR_EYES_REQUIRED');
  expect(await decide(w, other, gate)).toBe(APPLIED);
}

describe.skipIf(serverUrl === undefined)("a credential's agent's proposal", () => {
  it('is not its issuer’s to decide, and another person decides it', async () => {
    const task = await created(w, w.p, 'Proposed with a credential');
    await onlyAnother(await proposedWith(await issued(), task), w.q);
  });

  it('is still not its issuer’s once the credential is revoked', async () => {
    const key = await issued();
    const task = await created(w, w.p, 'Revoked after it proposed');
    const gate = await proposedWith(key, task);
    const revoked = await w.world.asPerson(w.p, {
      command: 'credential.revoke',
      operationId: randomUUID(),
      credentialId: key.credentialId,
    });
    expect(codeOf(revoked)).toBe(APPLIED);
    await onlyAnother(gate, w.q);
  });

  it('is still not its issuer’s once the task is handed to someone else', async () => {
    const task = await created(w, w.p, 'Handed on after it proposed');
    const gate = await proposedWith(await issued(), task);
    expect(codeOf(await assign(w, w.p, task, { assignee: w.q.personId }))).toBe(APPLIED);
    await onlyAnother(gate, r);
  });
});

describe.skipIf(serverUrl === undefined)("a task a credential's agent holds", () => {
  it('has no gate for its issuer to decide, whoever proposed', async () => {
    const key = await issued();
    const task = await created(w, w.p, 'Held by the agent');
    expect(codeOf(await assign(w, w.p, task, { agent: key.agentActorId }))).toBe(APPLIED);
    const proposed = detailOf(await w.world.asPerson(w.q, await proposal(task)));
    const gate = {
      gateId: String(proposed['gateId']),
      versionId: String(proposed['versionId']),
    };
    await onlyAnother(gate, r);
  });
});
