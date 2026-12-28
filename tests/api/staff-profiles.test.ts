// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: Staff edit only their own profile. The Team read stays inside one business and excludes clients and guests. Presence requires live board connections.
//
// Staff profiles on a real database: staff save only their own profile, the Team
// read sees it, presence shows only where board streams reach this process, and
// another business, a client or a guest can neither read nor write a profile.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { PREFIX } from '../../packages/core-wire/src/index.ts';
import { composeApi } from '../../apps/api/server.ts';
import { startLiveTopics } from '../../apps/api/live.ts';
import { runtimeKeys } from '../../packages/core-runtime/src/index.ts';
import type { Listener } from '../../packages/core-records/src/index.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { testSignIn } from '../support/sign-in.ts';
import { enrol, grantTo, type Member } from '../commands/fixture.ts';
import { createTask, openSchedules, type Schedules } from '../runtime/schedules-harness.ts';
import { cq8World } from '../runtime/cq-8-world.ts';
import { ISSUER, authorised, post, tokenFor } from './fixture.ts';
import { fields, ownProfile, presenceWithStreams, profiles } from './staff-profile-cases.ts';

const serverUrl = databaseUrlFromEnvironment();
if (serverUrl === undefined) console.warn('api/staff-profiles: DATABASE_URL is unset.');

let s: Schedules;
let key: string;
let api: Hono;

const keyOf = async (business: string): Promise<string> => {
  const rows = await s.db.admin.execute<{ key: string }>(
    'select key from public.businesses where id = $1',
    [business],
  );
  return String(rows[0]?.key);
};

/** A member of this business who may list its people. */
const teammate = async (): Promise<Member> => {
  const who = await enrol(s.db.app, s.business, `sp-${randomUUID().slice(0, 8)}`);
  await s.db.app.withBusiness(s.business, async (tx) => {
    await grantTo(tx, who, 'read', undefined, false, 'person');
  });
  return who;
};

const nameOf = async (reader: Member, subject: Member): Promise<string | undefined> => {
  const answer = await post(
    api,
    `${PREFIX.person}${key}/team/list`,
    {},
    authorised(await tokenFor(reader.presented.subject)),
  );
  const people = answer.body['people'] as { personId: string; name: string }[];
  return people.find((person) => person.personId === subject.personId)?.name;
};

const names = (answer: { body: Record<string, unknown> }): string => JSON.stringify(answer.body);

async function ownAndTeamRead(): Promise<void> {
  const me = await teammate();
  const mate = await teammate();
  await ownProfile(s, api, key, me, mate);
  expect(await nameOf(mate, me)).toBe('Alex');
}

async function presenceFromStreams(): Promise<void> {
  const topics = await startLiveTopics({
    listen: () => Promise.resolve(),
    close: () => Promise.resolve(),
  } as unknown as Listener);
  try {
    const live = composeApi({
      database: s.db.app,
      admin: s.db.admin,
      signIn: testSignIn(ISSUER),
      keys: runtimeKeys({ ...process.env }),
      live: { topics },
    }).app;
    await presenceWithStreams(live, topics, s.business, key, await teammate(), await teammate());
  } finally {
    await topics.close();
  }
}

/** Another business: refused at our key, and its own read names nobody of ours. */
async function otherBusiness(): Promise<void> {
  const me = await teammate();
  const other = await cq8World(s).party(`sp-${randomUUID().slice(0, 8)}`);
  const otherKey = await keyOf(other.id);
  await s.db.app.withBusiness(other.id, async (tx) => {
    await grantTo(tx, other.member, 'read', undefined, false, 'person');
  });
  expect((await profiles(api, key, other.member)).status).toBe(403);
  expect((await profiles(api, key, other.member, fields)).status).toBe(403);
  const outside = await profiles(api, otherKey, other.member);
  expect(outside.status).toBe(200);
  expect(names(outside)).not.toContain(me.personId);
}

/** Two clients of this business and a guest: no profile read or write is theirs. */
async function notStaff(): Promise<void> {
  const me = await teammate();
  const world = cq8World(s);
  const taskId = await createTask(s, `sp-${randomUUID()}`);
  await s.db.app.withBusiness(s.business, async (tx) => await grantTo(tx, s.decider, 'share'));
  const shut = async (outsider: Member): Promise<void> => {
    expect((await profiles(api, key, outsider)).status).toBe(404);
    expect((await profiles(api, key, outsider, fields)).status).toBe(404);
    expect(names(await profiles(api, key, me))).not.toContain(outsider.personId);
  };
  for (const name of ['sp-client-1', 'sp-client-2']) {
    // oxlint-disable-next-line no-await-in-loop
    await shut(await world.client(s.business, s.decider, name, taskId));
  }
  const guest = await teammate();
  await s.db.admin.execute(
    "update public.memberships set role_key = 'guest' where business_id = $1 and person_id = $2",
    [s.business, guest.personId],
  );
  await shut(guest);
}

describe.skipIf(serverUrl === undefined)('staff profiles', () => {
  beforeAll(async () => {
    s = await openSchedules('staffprofiles', 1_000_000);
    key = await keyOf(s.business);
    api = composeApi({
      database: s.db.app,
      admin: s.db.admin,
      signIn: testSignIn(ISSUER),
      keys: runtimeKeys({ ...process.env }),
    }).app;
  }, 180_000);

  afterAll(async () => {
    await s?.db.drop();
  });

  it('staff save only their own profile and the Team read sees the new name', ownAndTeamRead);
  it('shows presence only where board streams reach this process', presenceFromStreams);
  it(
    'another business cannot read or write a profile here, and its own read names nobody of ours',
    otherBusiness,
  );
  it('a client or a guest of this business has no profile read or write', notStaff);
});
