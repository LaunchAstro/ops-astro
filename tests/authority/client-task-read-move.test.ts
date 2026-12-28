// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: A detail read holds and rechecks client task reach after a concurrent client move.
import { afterAll, beforeAll, expect, it as vitestIt } from 'vitest';
import { executeRead } from '../../packages/core-commands/src/reads/execute.ts';
import { isCommandRefusal } from '../../packages/core-commands/src/commands/refusal.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { hold, waiterOf } from '../support/lock-wait-race.ts';
import { clientTaskWorld, scopedMember, type ClientTaskWorld } from './client-task-scope-world.ts';

const serverUrl = databaseUrlFromEnvironment();
const it = serverUrl === undefined ? vitestIt.skip : vitestIt;
let w: ClientTaskWorld;
beforeAll(async () => {
  if (serverUrl !== undefined) w = await clientTaskWorld('clientreadmove');
}, 180_000);
afterAll(async () => await w?.db.drop());

it('a client-backed detail read waits for a concurrent move and refuses the former client', async () => {
  const { member } = await scopedMember(w);
  const held = await hold(w.db, async (execute) => {
    await execute(
      "update records set data = jsonb_set(data, '{client}', to_jsonb($2::text)) where id = $1",
      [w.task, w.other],
    );
  });
  const reading = executeRead(w.db.app, w.alpha, member.presented, {
    read: 'task.read',
    recordId: w.task,
  });
  try {
    await waiterOf(w.db, held);
  } finally {
    await held.letGo();
  }
  expect(isCommandRefusal(await reading)).toBe(true);
}, 15_000);
