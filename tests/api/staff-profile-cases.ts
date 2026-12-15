// SPDX-License-Identifier: AGPL-3.0-only
import { randomUUID } from 'node:crypto';
import type { Hono } from 'hono';
import { expect } from 'vitest';
import { PREFIX, type StaffProfile } from '../../packages/core-wire/src/index.ts';
import { enrol, type Member } from '../commands/fixture.ts';
import type { Schedules } from '../runtime/schedules-harness.ts';
import { jpeg } from '../support/profile-thumbnail.ts';
import { authorised, post, tokenFor, type Answer } from './fixture.ts';

export const fields: Omit<StaffProfile, 'personId' | 'actorId' | 'online'> = {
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
): Promise<Answer> =>
  await post(
    api,
    `${PREFIX.person}${at}/account/${body === undefined ? 'profiles' : 'profile'}`,
    body ?? {},
    authorised(await tokenFor(who.presented.subject)),
  );

export async function ownProfile(
  s: Schedules,
  api: Hono,
  key: string,
  me: Member,
  mate: Member,
): Promise<void> {
  const expected = { ...fields, personId: me.personId, actorId: me.actorId, online: false };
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
  expect(theirView.body['profiles']).toContainEqual(expected);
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
