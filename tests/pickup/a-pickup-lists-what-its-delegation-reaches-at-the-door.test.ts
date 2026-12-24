// SPDX-License-Identifier: AGPL-3.0-only
//
// An agent pickup tells its worker which operations it may send. The list is
// checked against the agent door itself, under the pickup's own credential:
// every operation listed passes the door's delegation checks (whatever it
// answers next, it is never a reach refusal), and every operation the door
// judges on the work's own task that is not listed is refused there for
// reach. The list is information only; the door's checks are unchanged.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AGENT_OPERATIONS } from '../../packages/core-commands/src/commands/agent-operations.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { createControls, detailOf, type Controls } from '../api/controls-fixture.ts';

const serverUrl = databaseUrlFromEnvironment();

/** The door's refusals for an operation the delegation does not reach. */
const REACH = new Set([
  'DELEGATION_EXCLUDES_OPERATION',
  'DELEGATION_EXCLUDES_DECISION',
  'DELEGATION_OUT_OF_PURPOSE',
  'DELEGATION_NARROWED',
  'SCOPE_NOT_GRANTED',
]);

/** Ends the lease or the run: sent last, so nothing before them meets a settled lease. */
const LAST = ['run.delegate_child', 'run.end', 'task.handback'];

const onItsTask = (name: string): boolean => {
  const operation = AGENT_OPERATIONS.get(name as never);
  if (operation === undefined) return false;
  return operation.open(
    (row) =>
      row.authority === 'purpose' ||
      (row.authority === 'record' && ['lease', 'record', 'task'].includes(row.subjectTask)),
  );
};

describe.skipIf(serverUrl === undefined)('a pickup lists what its delegation reaches', () => {
  let c: Controls;

  beforeAll(async () => {
    c = await createControls('pickup_reach');
  }, 120_000);
  afterAll(async () => {
    await c?.drop();
  });

  it('every listed operation passes the door, and every unlisted one on its task is refused for reach', async () => {
    const task = await c.createTask(`reach ${randomUUID()}`);
    const proposal = await c.propose(task.id, task.revision, `reach_${randomUUID().slice(0, 8)}`);
    const reservationId = await c.approve(proposal);
    const picked = await c.asAgent('task.pickup', { operationId: randomUUID(), reservationId });
    expect(picked.status, JSON.stringify(picked.body)).toBe(200);
    const detail = detailOf(picked);
    const listed = new Set(detail['permittedOperations'] as string[]);
    const credential = String(detail['credential']);
    const body = {
      leaseId: detail['leaseId'],
      fence: detail['fence'],
      recordId: task.id,
      taskId: task.id,
    };
    const judged = [...AGENT_OPERATIONS.keys()].map(String).filter((name) => onItsTask(name));
    const unlisted = judged.filter((name) => !listed.has(name));
    const ordered = [
      ...[...listed].filter((name) => !LAST.includes(name)),
      ...LAST.filter((name) => listed.has(name)),
    ];
    for (const name of [...unlisted, ...ordered]) {
      // One call at a time: a lease-ending call must come after the rest.
      // oxlint-disable-next-line no-await-in-loop
      const answer = await c.asAgent(name, { operationId: randomUUID(), ...body }, credential);
      const code = String((answer.body as Record<string, unknown>)['code'] ?? '');
      if (listed.has(name)) expect(REACH.has(code), `${name} answered ${code}`).toBe(false);
      else expect(REACH.has(code), `${name} answered ${code}`).toBe(true);
    }
  }, 120_000);
});
