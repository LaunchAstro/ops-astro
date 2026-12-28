// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite conformance: An agent pickup's permittedOperations matches the agent door under that pickup's credential: every listed operation passes the door's delegation checks, and every unlisted operation judged on the work's own task is refused there for reach.
//
// An agent pickup tells its worker which operations it may send. The list is
// checked against the agent door itself, under the pickup's own credential:
// every operation listed passes the door's delegation checks, and every
// operation the door judges on the work's own task that is not listed is
// refused there for reach. The list is information only.
//
// The door reads a body's operands before the delegation (`runRow`,
// `agent-envelope.ts`), so a badly formed body is refused on its fields and
// says nothing of reach. Each body is therefore sent first with no credential:
// the door must refuse it for having none, which it does only once the
// operands have passed. The same body then goes under the credential.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AGENT_OPERATIONS } from '../../packages/core-commands/src/commands/agent-operations.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { createControls, type Controls } from '../api/controls-fixture.ts';
import type { Answer } from '../api/fixture.ts';
import { OPERANDS } from '../api/taken-launch-operands.ts';
import { grantTo } from '../commands/fixture.ts';

const serverUrl = databaseUrlFromEnvironment();

/** The door's refusals for an operation the delegation does not reach. */
const REACH = new Set([
  'DELEGATION_EXCLUDES_OPERATION',
  'DELEGATION_EXCLUDES_DECISION',
  'DELEGATION_OUT_OF_PURPOSE',
  'DELEGATION_NARROWED',
  'SCOPE_NOT_GRANTED',
]);

/** The door's answers before it judges reach: a delegation that no longer stands, or too many calls. */
const UNJUDGED = new Set(['DELEGATION_NOT_LIVE', 'QUOTA_EXCEEDED']);

/** The operations a pickup reaches only where its approving person holds `run:write`. */
const WITH_RUN_WRITE = ['live_correction.request', 'run.delegate_child', 'run.revise_state'];

/** What is wrong with `answer`, given whether the pickup listed the operation, or nothing. */
function mismatch(name: string, listed: boolean, answer: Answer): readonly string[] {
  const code = String(answer.body['code'] ?? 'none');
  const past = answer.status !== 500 && !UNJUDGED.has(code) && !REACH.has(code);
  if (listed ? past : REACH.has(code)) return [];
  return [`${name} is ${listed ? 'listed' : 'not listed'} and answered ${answer.status} ${code}`];
}

/** Where the door finds the task of each operation it judges on the work's own, by name. */
const ON_ITS_TASK: ReadonlyMap<string, string> = new Map(
  [...AGENT_OPERATIONS].flatMap(([name, operation]) => {
    const subject = operation.open((row) =>
      row.authority === 'record' ? row.subjectTask : row.authority,
    );
    return ['purpose', 'lease', 'record', 'task'].includes(subject) ? [[name, subject]] : [];
  }),
);

interface Picked {
  readonly listed: readonly string[];
  readonly credential: string;
  readonly names: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
}

/** A new task's approved work, picked up, and what a call names it by. */
async function pickedUp(c: Controls): Promise<Picked> {
  const task = await c.createTask(`reach ${randomUUID()}`);
  const proposal = await c.propose(task.id, task.revision, `reach_${randomUUID().slice(0, 8)}`);
  const detail = await c.pickup(await c.approve(proposal));
  return {
    listed: detail['permittedOperations'] as string[],
    credential: String(detail['credential']),
    names: {
      purpose: {},
      lease: { leaseId: detail['leaseId'], fence: detail['fence'] },
      record: { recordId: task.id },
      task: { taskId: task.id },
    },
  };
}

/** Each operation judged on the work's own task whose answer disagrees with the pickup's list. */
async function disagreements(c: Controls, listed: readonly string[]): Promise<readonly string[]> {
  const wrong: string[] = [];
  /* oxlint-disable no-await-in-loop -- one call at a time, each on a pickup of its own */
  for (const [name, subject] of ON_ITS_TASK) {
    const picked = await pickedUp(c);
    expect(picked.listed).toStrictEqual(listed);
    const body =
      name === 'live_correction.request'
        ? { ...picked.names['task'], page: '/', word: 'teh', replacement: 'the' }
        : { ...OPERANDS[name], ...picked.names[subject] };
    const without = await c.asAgent(name, body);
    expect(without.body['code'], `${name} with no credential`).toBe(
      'DELEGATION_EXCLUDES_OPERATION',
    );
    const answer = await c.asAgent(name, body, picked.credential);
    wrong.push(...mismatch(name, listed.includes(name), answer));
  }
  /* oxlint-enable no-await-in-loop */
  return wrong;
}

describe.skipIf(serverUrl === undefined)('a pickup lists what its delegation reaches', () => {
  let c: Controls;

  beforeAll(async () => {
    c = await createControls('pickup_reach');
  }, 120_000);
  afterAll(async () => {
    await c?.drop();
  });

  it('every listed operation passes the door, and every unlisted one on its task is refused for reach', async () => {
    const { listed } = await pickedUp(c);
    expect(listed.filter((name) => !ON_ITS_TASK.has(name))).toStrictEqual([]);
    expect(listed).toEqual(expect.arrayContaining(['task.dispatch', 'task.observe']));
    for (const name of WITH_RUN_WRITE) expect(listed).not.toContain(name);
    expect(await disagreements(c, listed)).toStrictEqual([]);
  }, 120_000);

  it('a pickup whose person holds run:write lists the operations that need it, and each passes', async () => {
    await c.fixture.db.app.withBusiness(c.fixture.business, async (tx) => {
      await grantTo(tx, c.manager, 'write', undefined, false, 'run');
    });
    const { listed } = await pickedUp(c);
    expect(listed).toEqual(expect.arrayContaining([...WITH_RUN_WRITE]));
    expect(await disagreements(c, listed)).toStrictEqual([]);
  }, 120_000);
});
