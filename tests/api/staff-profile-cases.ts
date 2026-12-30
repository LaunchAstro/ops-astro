// SPDX-License-Identifier: AGPL-3.0-only
import { randomUUID } from 'node:crypto';
import type { Hono } from 'hono';
import { expect } from 'vitest';
import { PREFIX, type StaffProfile } from '../../packages/core-wire/src/index.ts';
import type { LiveTopics } from '../../apps/api/live.ts';
import { enrol, type Member } from '../commands/fixture.ts';
import type { Schedules } from '../runtime/schedules-harness.ts';
import { jpeg } from '../support/profile-thumbnail.ts';
import { authorised, post, tokenFor, type Answer } from './fixture.ts';

export const fields: Omit<StaffProfile, 'personId' | 'actorId' | 'presence' | 'photoVersion'> = {
  name: 'Alex',
  pronunciation: 'AL-ex',
  about: 'Studio coordinator',
  photo: jpeg,
  timeZone: 'Australia/Brisbane',
};

export const profiles = async (
  api: Hono,
  at: string,
  who: Member,
  body?: unknown,
  activeForMs?: number,
): Promise<Answer> =>
  await post(
    api,
    `${PREFIX.person}${at}/account/${body === undefined ? 'profiles' : 'profile'}`,
    body ?? (activeForMs === undefined ? {} : { activeForMs }),
    authorised(await tokenFor(who.presented.subject)),
  );

const rowOf = (answer: Answer, who: Member): StaffProfile | undefined =>
  (answer.body['profiles'] as readonly StaffProfile[]).find((one) => one.personId === who.personId);

/** A photo comes with its version, and not a second time to a caller that names it (#3379). */
async function photoSentOnce(
  api: Hono,
  at: string,
  reader: Member,
  first: Answer,
  owner: Member,
): Promise<string> {
  const ask = async (body: unknown): Promise<Answer> =>
    await post(
      api,
      `${PREFIX.person}${at}/account/profiles`,
      body,
      authorised(await tokenFor(reader.presented.subject)),
    );
  const version = rowOf(first, owner)?.photoVersion ?? '';
  expect(version).toMatch(/^[0-9a-f]{64}$/u);
  const again = await ask({ knownPhotos: [version] });
  expect(rowOf(again, owner)).toEqual({ ...rowOf(first, owner), photo: null });
  expect(JSON.stringify(again.body)).not.toContain('data:image');
  expect(rowOf(await ask({ knownPhotos: ['0'.repeat(64)] }), owner)?.photo).toBe(fields.photo);
  const tooMany = Array.from({ length: 501 }, () => version);
  for (const knownPhotos of ['all', [version, 1], ['short'], tooMany])
    // oxlint-disable-next-line no-await-in-loop -- one refusal at a time
    expect((await ask({ knownPhotos })).status).toBe(400);
  return version;
}

export async function ownProfile(
  s: Schedules,
  api: Hono,
  key: string,
  me: Member,
  mate: Member,
): Promise<void> {
  // This composition has no live connection source, as on hosted: presence is withheld.
  const expected = { ...fields, personId: me.personId, actorId: me.actorId };
  expect((await profiles(api, key, me, fields)).body).toEqual({ profile: expected });
  expect((await profiles(api, key, me, { ...fields, email: 'alex@example.org' })).status).toBe(400);
  expect(
    (await profiles(api, key, mate, { ...fields, personId: me.personId, name: 'Forged' })).status,
  ).toBe(400);
  expect(
    (
      await profiles(api, key, me, {
        ...fields,
        name: 'Changed',
        photo: 'https://example.org/avatar',
      })
    ).status,
  ).toBe(422);
  const theirView = await profiles(api, key, mate);
  expect(theirView.body['personId']).toBe(mate.personId);
  const version = await photoSentOnce(api, key, mate, theirView, me);
  expect(theirView.body['profiles']).toContainEqual({ ...expected, photoVersion: version });
  const selfOnly = await enrol(s.db.app, s.business, `mp710-${randomUUID().slice(0, 8)}`);
  expect((await profiles(api, key, selfOnly)).body['profiles']).toEqual([
    expect.objectContaining({ personId: selfOnly.personId }),
  ]);
  expect((await profiles(api, key, me, { ...fields, about: '', photo: null })).status).toBe(200);
  expect((await profiles(api, key, mate)).body['profiles']).toContainEqual({
    ...expected,
    about: '',
    photo: null,
  });
  for (const path of ['profile', 'profiles']) {
    // oxlint-disable-next-line no-await-in-loop
    expect((await post(api, `${PREFIX.agent}${key}/account/${path}`, {})).status).toBe(404);
  }
}

type Listed = readonly { readonly personId: string; readonly presence?: string }[];
const presenceOf = (answer: Answer, who: Member): string | undefined =>
  (answer.body['profiles'] as Listed).find((one) => one.personId === who.personId)?.presence;

/** With board streams on this process: a stream alone is Away, none is Offline, input is Online. */
export async function presenceWithStreams(
  api: Hono,
  topics: LiveTopics,
  business: string,
  key: string,
  me: Member,
  mate: Member,
): Promise<void> {
  const stop = topics.subscribeBoard(
    business,
    me.personId,
    () => {},
    () => Promise.resolve(),
  );
  try {
    const before = await profiles(api, key, mate);
    expect(presenceOf(before, me)).toBe('away');
    expect(presenceOf(before, mate)).toBe('offline');
    expect(presenceOf(await profiles(api, key, me, undefined, 60_000), me)).toBe('online');
    expect(presenceOf(await profiles(api, key, mate), me)).toBe('online');
  } finally {
    stop();
  }
  expect(presenceOf(await profiles(api, key, mate), me)).toBe('offline');
}
