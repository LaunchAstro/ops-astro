// SPDX-License-Identifier: AGPL-3.0-only
//
// Ticket #3660 (owner decision Q77): a timer starting or stopping tells the
// business's timing list at commit, once per transaction, with no time and no
// person. Only a token minted for that business and listing the topic hears
// it: a token for another business, a token without the topic and a sign-in
// token hear nothing. Who is minted the topic (owners and admins alone) is
// the mint route's (`the-timing-list-admits-only-owners-and-admins-of-its-business`).
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { createRealtimeDatabase, type RealtimeDatabase } from '../support/realtime-database.ts';
import { asIssued } from '../support/realtime-hub.ts';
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

const insertEntry = `insert into public.time_entries
    (business_id, id, task_id, person_id, actor_id, started_at, ad_hoc, source)
  values ($1, $2, $3, $4, $5, now() - interval '5 minutes', false, 'timer')`;
const timing = (world: LiveWorld): string => topicOf(world.id, 'timing');

async function start(world: LiveWorld): Promise<string> {
  const id = randomUUID();
  await hosted.app.withBusiness(world.id, async (tx) => {
    await tx.query(insertEntry, [world.id, id, world.tasks[0], world.ben.person, world.ben.actor]);
  });
  return id;
}

// eslint-disable-next-line max-lines-per-function -- one suite over shared databases
describe.skipIf(serverUrl === undefined)('timing list signals', { timeout: 60_000 }, () => {
  beforeAll(async () => {
    hosted = await createRealtimeDatabase('live_timing_list');
    alpha = await liveWorld(hosted.app, 'alpha');
    beta = await liveWorld(hosted.app, 'beta');
  }, 240_000);

  afterAll(async () => {
    await hosted?.drop();
  });

  beforeEach(async () => {
    await clearSignals(hosted.admin);
  });

  it('a committed start and stop each tell the business timing list once, with no time or person', async () => {
    const entry = await start(alpha);
    expect(said(await signals(hosted.admin))).toContain(`changed ${timing(alpha)}`);
    await clearSignals(hosted.admin);
    await hosted.app.withBusiness(alpha.id, async (tx) => {
      await tx.query(
        `update public.time_entries set ended_at = now(), minutes = 5
          where business_id = $1 and id = $2`,
        [alpha.id, entry],
      );
    });
    const sent = await signals(hosted.admin);
    expect(said(sent).filter((line) => line === `changed ${timing(alpha)}`)).toHaveLength(1);
    expect(said(sent)).not.toContain(`changed ${timing(beta)}`);
    for (const signal of sent) {
      expect(signal.topic).toMatch(TOPIC_SHAPE);
      expect(Object.keys(signal.payload)).toEqual(['r']);
      expect(JSON.stringify(signal.payload)).not.toMatch(/\d{4}-\d{2}-\d{2}T/u);
    }
  });

  it('a rolled-back start tells the timing list nothing', async () => {
    await expect(
      hosted.app.withBusiness(alpha.id, async (tx) => {
        await tx.query(insertEntry, [
          alpha.id,
          randomUUID(),
          alpha.tasks[1],
          alpha.ada.person,
          alpha.ada.actor,
        ]);
        throw new Error('roll back');
      }),
    ).rejects.toThrow('roll back');
    expect(await signals(hosted.admin)).toEqual([]);
  });

  it('positive: a token minted for this business listing its timing list hears it', async () => {
    expect(await mayReceive(hosted.admin, timing(alpha), minted(alpha.id, [timing(alpha)]))).toBe(
      true,
    );
  });

  it("another business's token hears nothing of this timing list, even one listing it", async () => {
    expect(await mayReceive(hosted.admin, timing(alpha), minted(beta.id, [timing(alpha)]))).toBe(
      false,
    );
  });

  it("a staff member's token, which lists the board but not the timing list, hears nothing of it", async () => {
    const board = topicOf(alpha.id, 'board');
    expect(await mayReceive(hosted.admin, timing(alpha), minted(alpha.id, [board]))).toBe(false);
  });

  it('a sign-in token, as a signed-out or client page holds, hears nothing of it', async () => {
    const claims = asIssued({ sub: randomUUID(), role: 'authenticated', aud: 'authenticated' });
    expect(await mayReceive(hosted.admin, timing(alpha), claims)).toBe(false);
  });
});
