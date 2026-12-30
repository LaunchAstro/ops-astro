// SPDX-License-Identifier: AGPL-3.0-only
//
// #3655: the people a picker offers changing tells that business's team
// readers, at commit, once per transaction. It says that something changed and
// never who or what. A client's contact, another business, a reader held to
// one client, a client's own login and a person whose right was taken away
// hear nothing. Each case asks the token the API mints and the receive policy.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { mintLiveToken } from '../../apps/api/live-realtime.ts';
import type { LiveMinting } from '../../apps/api/live-realtime-settings.ts';
import { isCommandRefusal } from '../../packages/core-commands/src/commands/refusal.ts';
import { revokeGrant } from '../../packages/core-records/src/authority/grants.ts';
import type { BusinessId, TenantQuery } from '../../packages/core-records/src/index.ts';
import {
  addClient,
  enrol,
  grantTo,
  installSpine,
  shareWithClient,
  WHOLE_BUSINESS,
  type Member,
} from '../commands/fixture.ts';
import { insertBusiness, insertMembership, insertPerson } from '../identity/fixture.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { createRealtimeDatabase, type RealtimeDatabase } from '../support/realtime-database.ts';
import {
  clearSignals,
  insertRecord,
  mayReceive,
  signals,
  topicOf,
  TOPIC_SHAPE,
} from './live-publish-world.ts';
import { LIVE_KEY_ID, liveKey, opened, PUBLISHABLE_KEY, REALTIME_URL } from './live-token-world.ts';

const CANARY = `canary-${randomUUID()}`;
const key = liveKey();
const minting: LiveMinting = {
  key: { ...(JSON.parse(key.setting) as Record<string, string>), kid: LIVE_KEY_ID, alg: 'ES256' },
  url: REALTIME_URL,
  apiKey: PUBLISHABLE_KEY,
};

let db: RealtimeDatabase;
let alpha: BusinessId;
let bravo: BusinessId;
let reader: Member;
let oneClient: Member;
let outside: Member;
let foreign: Member;
let contact: string;

const peopleSignals = async () =>
  (await signals(db.admin)).filter((one) => one.topic.endsWith(':people'));
const peopleTopics = async (): Promise<string[]> => (await peopleSignals()).map((one) => one.topic);

async function claimsOf(business: BusinessId, member: Member) {
  const asked = { topics: ['people'] };
  const answer = await mintLiveToken(db.app, { minting }, business, member.presented, asked);
  return isCommandRefusal(answer) ? undefined : opened(answer.token, key.publicJwk).claims;
}

async function hears(business: BusinessId, member: Member, topic: string): Promise<boolean> {
  const claims = await claimsOf(business, member);
  return claims !== undefined && (await mayReceive(db.admin, topic, claims));
}

const rename = async (tx: TenantQuery, person: string, name: string): Promise<void> => {
  await tx.query(
    'update public.people set display_name = $3 where business_id = $1 and id = $2::uuid',
    [tx.businessId, person, name],
  );
};
const away = async (tx: TenantQuery, person: string): Promise<void> => {
  await tx.query(
    `insert into public.person_availability (business_id, person_id, state, reason)
     values ($1, $2, 'away', $3)
     on conflict (business_id, person_id) do update set state = 'away', reason = excluded.reason`,
    [tx.businessId, person, CANARY],
  );
};
const leave = async (tx: TenantQuery, person: string): Promise<void> => {
  await tx.query(
    `update public.memberships set active = false, ended_at = now()
      where business_id = $1 and person_id = $2 and active`,
    [tx.businessId, person],
  );
};

// eslint-disable-next-line max-lines-per-function -- one suite over one hosted database
describe.skipIf(databaseUrlFromEnvironment() === undefined)('people live signals', () => {
  beforeAll(async () => {
    db = await createRealtimeDatabase('live_people');
    alpha = (await insertBusiness(db.app, 'alpha')) as BusinessId;
    bravo = (await insertBusiness(db.app, 'bravo')) as BusinessId;
    const { taskTypeId } = await installSpine(db.app, alpha);
    await installSpine(db.app, bravo);
    reader = await enrol(db.app, alpha, 'reader');
    oneClient = await enrol(db.app, alpha, 'one-client');
    foreign = await enrol(db.app, bravo, 'foreign');
    const client = randomUUID();
    await addClient(db.app, alpha, client, reader);
    const task = await db.app.withBusiness(alpha, async (tx) => {
      await grantTo(tx, reader, 'read', WHOLE_BUSINESS, false, 'person');
      for (const action of ['read', 'share'] as const) {
        // eslint-disable-next-line no-await-in-loop -- one transaction's grants, in order
        await grantTo(tx, reader, action);
      }
      await grantTo(tx, oneClient, 'read', { kind: 'party', id: client }, false, 'person');
      contact = await insertPerson(tx, `${CANARY} contact`);
      return await insertRecord(tx, taskTypeId, { title: 'made-up task' }, { client });
    });
    outside = await shareWithClient(db.app, alpha, reader, task);
    await db.app.withBusiness(bravo, async (tx) => {
      await grantTo(tx, foreign, 'read', WHOLE_BUSINESS, false, 'person');
    });
  }, 240_000);

  afterAll(async () => {
    await db?.drop();
  });

  beforeEach(async () => {
    await clearSignals(db.admin);
  });

  it('a member joining, renamed, away or leaving each tell the business once, and never who or what', async () => {
    let joined = '';
    const changes: readonly (readonly [string, (tx: TenantQuery) => Promise<void>])[] = [
      [
        'joining',
        async (tx) => {
          joined = await insertPerson(tx, `${CANARY} joined`);
          await insertMembership(tx, joined);
        },
      ],
      ['renamed', async (tx) => await rename(tx, joined, `${CANARY} renamed`)],
      ['away', async (tx) => await away(tx, joined)],
      ['leaving', async (tx) => await leave(tx, joined)],
    ];
    for (const [name, change] of changes) {
      // eslint-disable-next-line no-await-in-loop -- each change judged on its own
      await clearSignals(db.admin);
      // eslint-disable-next-line no-await-in-loop -- one after another
      await db.app.withBusiness(alpha, change);
      // eslint-disable-next-line no-await-in-loop -- each change judged on its own
      const sent = await peopleSignals();
      expect(
        sent.map((one) => `${one.event} ${one.topic}`),
        name,
      ).toEqual([`changed ${topicOf(alpha, 'people')}`]);
      expect(sent[0]?.topic).toMatch(TOPIC_SHAPE);
      expect(Object.keys(sent[0]?.payload ?? {}).toSorted()).toEqual(['id', 'r']);
      const text = JSON.stringify(sent);
      expect(text, name).not.toContain(CANARY);
      expect(text, name).not.toContain(joined);
    }
    expect(await hears(alpha, reader, topicOf(alpha, 'people'))).toBe(true);
  });

  it('several changes in one transaction tell once, only at its commit, and a rollback tells nobody', async () => {
    const both = async (tx: TenantQuery): Promise<void> => {
      await rename(tx, reader.personId, `${CANARY} ${randomUUID()}`);
      await away(tx, reader.personId);
      expect(await signals(db.admin)).toEqual([]);
    };
    await db.app.withBusiness(alpha, both);
    expect(await peopleTopics()).toEqual([topicOf(alpha, 'people')]);
    await clearSignals(db.admin);
    await expect(
      db.app.withBusiness(alpha, async (tx) => {
        await both(tx);
        throw new Error('roll back');
      }),
    ).rejects.toThrow('roll back');
    expect(await peopleTopics()).toEqual([]);
  });

  it('a save that keeps the name tells nobody', async () => {
    await db.app.withBusiness(alpha, async (tx) => {
      await tx.query(
        'update public.people set display_name = display_name where business_id = $1 and id = $2',
        [tx.businessId, reader.personId],
      );
    });
    expect(await peopleTopics()).toEqual([]);
  });

  it("by client: a client contact's change is not told, and a one-client reader or a client login hears nothing", async () => {
    await db.app.withBusiness(alpha, async (tx) => {
      await rename(tx, contact, `${CANARY} contact renamed`);
      await rename(tx, outside.personId, `${CANARY} login renamed`);
    });
    expect(await peopleTopics()).toEqual([]);
    expect(await hears(alpha, reader, topicOf(alpha, 'people'))).toBe(true);
    expect(await claimsOf(alpha, oneClient)).toBeUndefined();
    expect(await claimsOf(alpha, outside)).toBeUndefined();
  });

  it('by business: a change in one is not signalled to the other, nor heard by its reader', async () => {
    await db.app.withBusiness(bravo, async (tx) => {
      await rename(tx, foreign.personId, `${CANARY} foreign`);
    });
    expect(await peopleTopics()).toEqual([topicOf(bravo, 'people')]);
    expect(await hears(bravo, foreign, topicOf(bravo, 'people'))).toBe(true);
    expect(await hears(bravo, foreign, topicOf(alpha, 'people'))).toBe(false);
    expect(await hears(alpha, reader, topicOf(bravo, 'people'))).toBe(false);
    expect(await claimsOf(alpha, foreign)).toBeUndefined();
  });

  it('by person: a reader whose right was taken away, or whose membership ended, gets no next token', async () => {
    const revoked = await enrol(db.app, alpha, 'revoked');
    const leaver = await enrol(db.app, alpha, 'leaver');
    const grant = await db.app.withBusiness(alpha, async (tx) => {
      await grantTo(tx, leaver, 'read', WHOLE_BUSINESS, false, 'person');
      return await grantTo(tx, revoked, 'read', WHOLE_BUSINESS, false, 'person');
    });
    const topic = topicOf(alpha, 'people');
    expect(await hears(alpha, revoked, topic)).toBe(true);
    expect(await hears(alpha, leaver, topic)).toBe(true);
    await clearSignals(db.admin);
    await db.app.withBusiness(alpha, async (tx) => {
      await revokeGrant(tx, grant);
      await leave(tx, leaver.personId);
    });
    // Both are told their access moved, so an open page asks for a token again.
    const told = (await signals(db.admin)).map((one) => `${one.event} ${one.topic}`);
    for (const person of [revoked, leaver]) {
      expect(told).toContain(`access ${topicOf(alpha, 'person', person.personId)}`);
      // eslint-disable-next-line no-await-in-loop -- each person judged on their own
      expect(await claimsOf(alpha, person)).toBeUndefined();
    }
    expect(await hears(alpha, reader, topic)).toBe(true);
  });
});
