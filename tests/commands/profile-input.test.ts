// SPDX-License-Identifier: AGPL-3.0-only
import { expect, it } from 'vitest';
import { profileOf } from '../../packages/core-commands/src/commands/profile-input.ts';

import { jpeg } from '../support/profile-thumbnail.ts';

const fields = {
  name: 'Alex',
  pronunciation: 'AL-ex',
  about: 'Design',
  timeZone: 'Australia/Brisbane',
  photo: jpeg,
};

it('accepts a square JPEG or clears it and trims text', () => {
  expect(profileOf({ ...fields, name: ' Alex ' })).toEqual(fields);
  expect(profileOf({ ...fields, photo: null })).toEqual({ ...fields, photo: null });
});

it.each(['personId', 'actorId', 'businessId', 'email', 'online', 'away'])(
  'never accepts %s in the editable profile',
  (key) => {
    expect(profileOf({ ...fields, [key]: 'ignored' })).toMatchObject({
      refused: true,
      code: 'COMMAND_BODY_INVALID',
      names: [key],
    });
  },
);

const small = Buffer.from(jpeg.split(',')[1] ?? '', 'base64');
small.writeUInt16BE(111, small.indexOf(Buffer.from([255, 192])) + 5);
it.each([
  ['photo', 'https://example.org/photo.jpg'],
  ['photo', 'data:image/jpeg;base64,/9j/2Q=='],
  ['photo', 'data:image/jpeg;base64,' + small.toString('base64')],
  ['photo', jpeg + 'ABCD'],
  ['photo', jpeg + 'A'.repeat(32768)],
  ['photo', jpeg.slice(0, -4)],
  ['photo', jpeg.replace('jpeg', 'png')],
  ['timeZone', 'Incorrect/Nowhere'],
  ['name', ' '],
  ['name', 'a'.repeat(81)],
  ['pronunciation', 'a'.repeat(101)],
  ['about', 'a'.repeat(301)],
  ['about', '\u0000'],
  ['name', '\uD800'],
])('refuses invalid %s', (key, value) => {
  expect(profileOf({ ...fields, [key]: value })).toMatchObject({
    refused: true,
    code: 'FIELD_VALUE_INVALID',
    names: [key],
  });
});
