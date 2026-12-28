// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: Clients and Leads live signals reach only the people client.board shows that client to, by business, client and person
//
// #3356, the Clients and Leads boards alone. Both draw one `client.board` read
// and follow the `clients` publisher that already exists. Each case runs the
// path a page takes: the real command, the signal the database stored, the
// token the API mints for that person, and the receive policy asked with that
// token's own claims. Who hears of a client is who `client.board` shows it to:
// by business, by client and by person. Every name is made up.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { mintLiveToken } from '../../apps/api/live-realtime.ts';
import type { LiveMinting } from '../../apps/api/live-realtime-settings.ts';
import { executeCommand } from '../../packages/core-commands/src/commands/envelope.ts';
import { isCommandRefusal } from '../../packages/core-commands/src/commands/refusal.ts';
import { executeRead } from '../../packages/core-commands/src/reads/execute.ts';
import type { BusinessId } from '../../packages/core-records/src/index.ts';
import { revokeGrant } from '../../packages/core-records/src/authority/grants.ts';
import { enrol, grantTo, installSpine, WHOLE_BUSINESS, type Member } from '../commands/fixture.ts';
import { detailOf } from '../commands/docs-tree.ts';
import { insertBusiness } from '../identity/fixture.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { createRealtimeDatabase, type RealtimeDatabase } from '../support/realtime-database.ts';
import { clearSignals, mayReceive, signals, topicOf } from './live-publish-world.ts';
import { LIVE_KEY_ID, liveKey, opened, PUBLISHABLE_KEY, REALTIME_URL } from './live-token-world.ts';

const key = liveKey();
const minting: LiveMinting = {
  key: {
    ...(JSON.parse(key.setting) as Record<string, string>),
    kid: LIVE_KEY_ID,
    alg: 'ES256',
  },
  url: REALTIME_URL,
  apiKey: PUBLISHABLE_KEY,
};

let db: RealtimeDatabase;
let alpha: BusinessId;
let bravo: BusinessId;
let owner: Member;
/** Reaches one client alone. */
let oneClient: Member;
/** Inside the business, holding nothing. */
let nobody: Member;
let foreign: Member;
let mine: string;
let sibling: string;

const run = async (business: BusinessId, member: Member, body: Record<string, unknown>) =>
  detailOf(
    await executeCommand(db.app, business, member.presented, 'api', {
      operationId: randomUUID(),
      ...body,
    } as never),
  );
const lead = async (name: string, business: BusinessId = alpha, by: Member = owner) =>
  String(
    (await run(business, by, { command: 'client.create', name, lifecycle: 'Lead' }))['clientId'],
  );

/** The client topics the database sent: the whole book's, and each client's own. */
const told = async (): Promise<string[]> =>
  (await signals(db.admin))
    .map((signal) => signal.topic)
    .filter((topic) => /:clients?(?::|$)/u.test(topic))
    .toSorted();

/** Whether `member` hears any of `topics` with the token their Clients page is given. */
async function hears(business: BusinessId, member: Member, topics: readonly string[]) {
  const answer = await mintLiveToken(db.app, { minting }, business, member.presented, {
    topics: ['clients'],
  });
  if (isCommandRefusal(answer)) return false;
  const { claims } = opened(answer.token, key.publicJwk);
  for (const topic of topics) {
    // eslint-disable-next-line no-await-in-loop -- one probe at a time on the owner's connection
    if (await mayReceive(db.admin, topic, claims)) return true;
  }
  return false;
}

/** The client ids `client.board` shows `member`, or none when it refuses them. */
async function shown(business: BusinessId, member: Member): Promise<readonly string[]> {
  const answer = await executeRead(db.app, business, member.presented, { read: 'client.board' });
  return isCommandRefusal(answer) || !('clients' in answer)
    ? []
    : answer.clients.map((row) => ('clientId' in row ? String(row.clientId) : ''));
}

// eslint-disable-next-line max-lines-per-function -- one suite over one hosted database
describe.skipIf(databaseUrlFromEnvironment() === undefined)('Clients and Leads live', () => {
  beforeAll(async () => {
    db = await createRealtimeDatabase('live_client_boards');
    alpha = (await insertBusiness(db.app, 'alpha')) as BusinessId;
    bravo = (await insertBusiness(db.app, 'bravo')) as BusinessId;
    await installSpine(db.app, alpha);
    await installSpine(db.app, bravo);
    owner = await enrol(db.app, alpha, 'owner');
    oneClient = await enrol(db.app, alpha, 'one-client');
    nobody = await enrol(db.app, alpha, 'nobody');
    foreign = await enrol(db.app, bravo, 'foreign');
    for (const [business, member] of [
      [alpha, owner],
      [bravo, foreign],
    ] as const) {
      // eslint-disable-next-line no-await-in-loop -- one business at a time
      await db.app.withBusiness(business, async (tx) => {
        await grantTo(tx, member, 'read', WHOLE_BUSINESS, false, 'record');
        await grantTo(tx, member, 'write', WHOLE_BUSINESS, false, 'record');
        // `client.archive` asks `record:manage`; reading and writing alone do not reach it.
        await grantTo(tx, member, 'manage', WHOLE_BUSINESS, false, 'record');
      });
    }
    mine = await lead('Example Dental');
    sibling = await lead('Example Charity');
    await db.app.withBusiness(alpha, async (tx) => {
      await grantTo(tx, oneClient, 'read', { kind: 'party', id: mine }, false, 'record');
    });
  }, 240_000);

  afterAll(async () => {
    await db?.drop();
  });

  beforeEach(async () => {
    await clearSignals(db.admin);
  });

  const heardBy = async (topics: readonly string[]) => ({
    owner: await hears(alpha, owner, topics),
    oneClient: await hears(alpha, oneClient, topics),
    nobody: await hears(alpha, nobody, topics),
    foreign: await hears(bravo, foreign, topics),
  });

  it('a new lead is heard by the whole-book reader alone, and its name is in no signal', async () => {
    const id = await lead('Example Bakery');
    const topics = await told();
    expect(topics).toEqual([topicOf(alpha, 'client', id), topicOf(alpha, 'clients')].toSorted());
    expect(await heardBy(topics)).toEqual({
      owner: true,
      oneClient: false,
      nobody: false,
      foreign: false,
    });
    expect(JSON.stringify(await signals(db.admin))).not.toContain('Example Bakery');
    expect(await shown(alpha, owner)).toContain(id);
    expect(await shown(alpha, oneClient)).toEqual([mine]);
    expect(await shown(alpha, nobody)).toEqual([]);
    expect(await shown(bravo, foreign)).toEqual([]);
  });

  it.each([
    ['their client', () => mine, true],
    ['a sibling client', () => sibling, false],
  ])('converting %s from lead to client tells a one-client reader: %s', async (_, of, heard) => {
    const recordId = of();
    const read = await executeRead(db.app, alpha, owner.presented, {
      read: 'record.get',
      recordId,
    });
    if (isCommandRefusal(read) || !('record' in read)) throw new Error('record.get refused');
    const { revision } = read.record as { readonly revision: number };
    await clearSignals(db.admin);
    await run(alpha, owner, {
      command: 'record.update',
      recordId,
      expectedRevision: revision,
      fields: { lifecycle: 'Active' },
    });
    const topics = await told();
    expect(topics).toEqual(
      [topicOf(alpha, 'client', recordId), topicOf(alpha, 'clients')].toSorted(),
    );
    expect(await heardBy(topics)).toEqual({
      owner: true,
      oneClient: heard,
      nobody: false,
      foreign: false,
    });
  });

  it('a tag, a main contact and an archive each tell the board once', async () => {
    const id = await lead('Example Florist');
    for (const body of [
      {
        command: 'record.create',
        type: 'client_tag',
        clientRecordId: id,
        fields: { name: 'Example tag' },
      },
      {
        command: 'record.create',
        type: 'person',
        clientRecordId: id,
        fields: { name: 'Example Person' },
        main: true,
      },
      { command: 'client.archive', clientId: id },
    ]) {
      // eslint-disable-next-line no-await-in-loop -- each change judged on its own
      await clearSignals(db.admin);
      // eslint-disable-next-line no-await-in-loop -- one after another, as a person makes them
      await run(alpha, owner, body);
      // eslint-disable-next-line no-await-in-loop -- each change judged on its own
      const topics = await told();
      expect(topics, body.command).toEqual(
        [topicOf(alpha, 'client', id), topicOf(alpha, 'clients')].toSorted(),
      );
    }
    expect(await shown(alpha, owner)).not.toContain(id);
  });

  it("two businesses, both ways: neither hears nor is shown the other one's new lead", async () => {
    const ours = await lead('Example Nursery');
    const oursTold = await told();
    await clearSignals(db.admin);
    const theirs = await lead('Example Joinery', bravo, foreign);
    const theirsTold = await told();
    expect(oursTold).toEqual(
      [topicOf(alpha, 'client', ours), topicOf(alpha, 'clients')].toSorted(),
    );
    expect(theirsTold).toEqual(
      [topicOf(bravo, 'client', theirs), topicOf(bravo, 'clients')].toSorted(),
    );
    expect(await heardBy(oursTold)).toMatchObject({ owner: true, foreign: false });
    expect(await heardBy(theirsTold)).toEqual({
      owner: false,
      oneClient: false,
      nobody: false,
      foreign: true,
    });
    expect(await shown(alpha, owner)).not.toContain(theirs);
    expect(await shown(bravo, foreign)).toEqual([theirs]);
    // Asking at the other business's address gets no token there either.
    expect(await hears(bravo, owner, theirsTold)).toBe(false);
    expect(await hears(alpha, foreign, oursTold)).toBe(false);
  });

  it('access taken away: the next token hears only what is left, then nothing', async () => {
    const leaving = await enrol(db.app, alpha, 'leaving');
    const grants = await db.app.withBusiness(alpha, async (tx) => ({
      book: await grantTo(tx, leaving, 'read', WHOLE_BUSINESS, false, 'record'),
      one: await grantTo(tx, leaving, 'read', { kind: 'party', id: mine }, false, 'record'),
    }));
    const own = [topicOf(alpha, 'client', mine)];
    const others = [topicOf(alpha, 'client', sibling), topicOf(alpha, 'clients')];
    expect(await hears(alpha, leaving, others)).toBe(true);
    expect(await shown(alpha, leaving)).toContain(sibling);

    const takeAway = async (grant: string) => {
      await clearSignals(db.admin);
      await db.app.withBusiness(alpha, async (tx) => {
        expect(await revokeGrant(tx, grant)).not.toBeNull();
      });
      // The page is told its access moved, so it asks for a new token at once.
      expect(await signals(db.admin)).toContainEqual(
        expect.objectContaining({
          topic: topicOf(alpha, 'person', leaving.personId),
          event: 'access',
        }),
      );
    };
    await takeAway(grants.book);
    expect(await hears(alpha, leaving, others)).toBe(false);
    expect(await hears(alpha, leaving, own)).toBe(true);
    expect(await shown(alpha, leaving)).toEqual([mine]);

    await takeAway(grants.one);
    expect(await hears(alpha, leaving, [...own, ...others])).toBe(false);
    expect(await shown(alpha, leaving)).toEqual([]);
  });
});
