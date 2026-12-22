// SPDX-License-Identifier: AGPL-3.0-only
//
// Spec #3649, tickets #3656 and #3658 (owner decisions Q76 and Q77): a timer
// starting or stopping tells its task's readers and the business's timing
// list, at commit, once per transaction. The message carries no time and no
// person, so a staff reader's page never receives another person's start or
// elapsed time from it. Nothing is sent on rollback or to another business,
// client or task; the timing list's topic is the business's own.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { createRealtimeDatabase, type RealtimeDatabase } from '../support/realtime-database.ts';
import {
  clearSignals,
  liveWorld,
  mayReceive,
  minted,
  said,
  signals,
  topicOf,
  TOPIC_SHAPE,
  type LiveWorld,
} from './live-publish-world.ts';

const serverUrl = databaseUrlFromEnvironment();

let hosted: RealtimeDatabase;
let alpha: LiveWorld;
let beta: LiveWorld;

const timing = (world: LiveWorld = alpha) => topicOf(world.id, 'timing');

async function start(world: LiveWorld, task: string): Promise<string> {
  const id = randomUUID();
  await hosted.app.withBusiness(world.id, async (tx) => {
    await tx.query(
      `insert into public.time_entries
         (business_id, id, task_id, person_id, actor_id, started_at, ad_hoc, source)
       values ($1, $2, $3, $4, $5, now() - interval '5 minutes', false, 'timer')`,
      [world.id, id, task, world.ben.person, world.ben.actor],
    );
  });
  return id;
}

async function stop(world: LiveWorld, entry: string): Promise<void> {
  await hosted.app.withBusiness(world.id, async (tx) => {
    await tx.query(
      `update public.time_entries set ended_at = now(), minutes = 5
        where business_id = $1 and id = $2`,
      [world.id, entry],
    );
  });
}

// eslint-disable-next-line max-lines-per-function -- one suite over shared databases
describe.skipIf(serverUrl === undefined)('time entry live signals', { timeout: 60_000 }, () => {
  beforeAll(async () => {
    hosted = await createRealtimeDatabase('live_time_entries');
    alpha = await liveWorld(hosted.app, 'alpha');
    beta = await liveWorld(hosted.app, 'beta');
  }, 240_000);

  afterAll(async () => {
    await hosted?.drop();
  });

  beforeEach(async () => {
    await clearSignals(hosted.admin);
  });

  const task = () => topicOf(alpha.id, 'task', alpha.tasks[0]);

  it('a committed start and stop each tell the task and the timing list once, with no time or person', async () => {
    const entry = await start(alpha, alpha.tasks[0]);
    expect(said(await signals(hosted.admin)).toSorted()).toEqual(
      [`changed ${task()}`, `changed ${timing()}`].toSorted(),
    );
    await clearSignals(hosted.admin);
    await stop(alpha, entry);
    const sent = await signals(hosted.admin);
    expect(said(sent).toSorted()).toEqual([`changed ${task()}`, `changed ${timing()}`].toSorted());
    for (const signal of sent) {
      expect(signal.topic).toMatch(TOPIC_SHAPE);
      expect(Object.keys(signal.payload)).toEqual(['r']);
      const text = JSON.stringify(signal.payload);
      expect(text).not.toMatch(/\d{4}-\d{2}-\d{2}T/u);
      expect(text).not.toContain(alpha.ben.person);
    }
  });

  it("business, client and task: nothing reaches another business, the board, a client's topic or another task", async () => {
    await start(alpha, alpha.tasks[1]);
    const topics = (await signals(hosted.admin)).map((signal) => signal.topic);
    for (const topic of topics) expect(topic.startsWith(`live:${alpha.id}:`)).toBe(true);
    expect(topics).not.toContain(topicOf(alpha.id, 'board'));
    expect(topics).not.toContain(topicOf(alpha.id, 'party', alpha.clients[0]));
    expect(topics).not.toContain(topicOf(alpha.id, 'party', alpha.clients[1]));
    expect(topics).not.toContain(task());
  });

  it('a rolled-back start sends nothing', async () => {
    await expect(
      hosted.app.withBusiness(alpha.id, async (tx) => {
        await tx.query(
          `insert into public.time_entries
             (business_id, id, task_id, person_id, actor_id, started_at, ad_hoc, source)
           values ($1, $2, $3, $4, $5, now(), false, 'timer')`,
          [alpha.id, randomUUID(), alpha.tasks[0], alpha.ada.person, alpha.ada.actor],
        );
        throw new Error('roll back');
      }),
    ).rejects.toThrow('roll back');
    expect(await signals(hosted.admin)).toEqual([]);
  });

  it("only a token minted for this business's timing list hears it", async () => {
    expect(await mayReceive(hosted.admin, timing(), minted(alpha.id, [timing()]))).toBe(true);
    expect(await mayReceive(hosted.admin, timing(), minted(beta.id, [timing()]))).toBe(false);
    expect(await mayReceive(hosted.admin, timing(), minted(alpha.id, [task()]))).toBe(false);
  });
});
