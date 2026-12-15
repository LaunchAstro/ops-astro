// SPDX-License-Identifier: AGPL-3.0-only
import { expect, it } from 'vitest';
import { profileOf } from '../../packages/core-commands/src/commands/profile-input.ts';

import { canvasJpeg, jpeg } from '../support/profile-thumbnail.ts';

const fields = {
  name: 'Alex',
  pronunciation: 'AL-ex',
  about: 'Design',
  timeZone: 'Australia/Brisbane',
  photo: jpeg,
};

it('accepts a square JPEG or clears it and trims text', () => {
  expect(profileOf({ ...fields, about: 'Design\nPhotography' })).toEqual({
    ...fields,
    about: 'Design\nPhotography',
  });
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

const bytes = Buffer.from(jpeg.split(',')[1] ?? '', 'base64');
const segment = (marker: number, body: string): Buffer => {
  const head = Buffer.alloc(4);
  head.writeUInt16BE(marker);
  head.writeUInt16BE(body.length + 2, 2);
  return Buffer.concat([head, Buffer.from(body, 'latin1')]);
};
const afterApp0 = 2 + 2 + bytes.readUInt16BE(4);
const encode = (image: Buffer): string => 'data:image/jpeg;base64,' + image.toString('base64');

it('drops the Exif, Photoshop and comment segments a WebKit canvas adds, and stores the rest', () => {
  const webkit = Buffer.concat([
    bytes.subarray(0, afterApp0),
    segment(0xffe1, 'Exif\0\0MM\0*\0\0\0\u0008\0\0'),
    segment(0xffed, 'Photoshop 3.0\u00008BIM'),
    segment(0xfffe, 'a comment'),
    bytes.subarray(afterApp0),
  ]);
  expect(profileOf({ ...fields, photo: encode(webkit) })).toEqual(fields);
});

it('keeps restart markers and their interval in the scan', () => {
  const end = bytes.length - 2;
  const restarts = Buffer.concat([
    bytes.subarray(0, afterApp0),
    segment(0xffdd, '\0\u0004'),
    bytes.subarray(afterApp0, end - 4),
    Buffer.from([0xff, 0xd0]),
    bytes.subarray(end - 4),
  ]);
  expect(profileOf({ ...fields, photo: encode(restarts) })).toEqual({
    ...fields,
    photo: encode(restarts),
  });
});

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
  ['name', 'Alex\u202Egnp.exe'],
  ['name', 'Al\tex'],
  ['pronunciation', 'AL-\nex'],
  ['about', 'Design\n\u202Eeman'],
])('refuses invalid %s', (key, value) => {
  expect(profileOf({ ...fields, [key]: value })).toMatchObject({
    refused: true,
    code: 'FIELD_VALUE_INVALID',
    names: [key],
  });
});

/** The fixture with the first segment of `marker` given a new body. */
function withBody(marker: number, body: Buffer): string {
  let at = 2;
  while (bytes.readUInt16BE(at) !== marker) at += 2 + bytes.readUInt16BE(at + 2);
  const end = at + 2 + bytes.readUInt16BE(at + 2);
  const head = Buffer.alloc(4);
  head.writeUInt16BE(marker);
  head.writeUInt16BE(body.length + 2, 2);
  return encode(Buffer.concat([bytes.subarray(0, at), head, body, bytes.subarray(end)]));
}

it.each([
  ['an empty quantisation table', withBody(0xffdb, Buffer.alloc(0))],
  ['a short quantisation table', withBody(0xffdb, Buffer.alloc(40))],
  ['an empty Huffman table', withBody(0xffc4, Buffer.alloc(0))],
  ['a Huffman table with no symbols', withBody(0xffc4, Buffer.alloc(17))],
  [
    'a frame naming two components',
    withBody(0xffc0, Buffer.from([8, 0, 112, 0, 112, 2, 1, 17, 0])),
  ],
  [
    'a scan header longer than its components',
    withBody(0xffda, Buffer.from([1, 1, 0, 0, 63, 0, 9])),
  ],
])('Sol proof, criterion 2: refuses %s', (_case, photo) => {
  expect(profileOf({ ...fields, photo })).toMatchObject({
    refused: true,
    code: 'FIELD_VALUE_INVALID',
    names: ['photo'],
  });
});

it('keeps a real browser canvas thumbnail as it was sent', () => {
  expect(profileOf({ ...fields, photo: canvasJpeg })).toEqual({ ...fields, photo: canvasJpeg });
});

const huffmanCounts = Buffer.concat([
  Buffer.from([0, 3]),
  Buffer.alloc(15),
  Buffer.from([0, 1, 2]),
]);
it.each([
  ['a Huffman table with more codes than its lengths hold', withBody(0xffc4, huffmanCounts)],
  [
    'a component sampled zero times',
    withBody(0xffc0, Buffer.from([8, 0, 112, 0, 112, 1, 1, 0, 0])),
  ],
  ['a scan naming a component the frame lacks', withBody(0xffda, Buffer.from([1, 2, 0, 0, 63, 0]))],
  [
    'a scan naming an undefined Huffman table',
    withBody(0xffda, Buffer.from([1, 1, 0x33, 0, 63, 0])),
  ],
  ['a progressive scan spectrum', withBody(0xffda, Buffer.from([1, 1, 0, 0, 5, 0]))],
])('Sol proof, criterion 2: refuses %s', (_case, photo) => {
  expect(profileOf({ ...fields, photo })).toMatchObject({
    refused: true,
    code: 'FIELD_VALUE_INVALID',
    names: ['photo'],
  });
});

/** The Brave canvas fixture with its frame body replaced. */
function canvasWithFrame(body: Buffer): string {
  const image = Buffer.from(canvasJpeg.split(',')[1] ?? '', 'base64');
  let at = 2;
  while (image.readUInt16BE(at) !== 0xffc0) at += 2 + image.readUInt16BE(at + 2);
  const end = at + 2 + image.readUInt16BE(at + 2);
  const head = Buffer.from([0xff, 0xc0, 0, body.length + 2]);
  return encode(Buffer.concat([image.subarray(0, at), head, body, image.subarray(end)]));
}

const dcSixteen = Buffer.concat([Buffer.from([0, 1]), Buffer.alloc(15), Buffer.from([16])]);
const oversampled = Buffer.from([8, 0, 112, 0, 112, 3, 1, 0x44, 0, 2, 0x44, 1, 3, 0x44, 1]);
const fractional = Buffer.from([8, 0, 112, 0, 112, 3, 1, 0x31, 0, 2, 0x21, 1, 3, 0x11, 1]);
it.each([
  ['a DC Huffman symbol above 15', withBody(0xffc4, dcSixteen)],
  ['three components sampled past one scan’s limit', canvasWithFrame(oversampled)],
  ['sampling one component cannot divide', canvasWithFrame(fractional)],
])('Sol proof, criterion 2: refuses %s', (_case, photo) => {
  expect(profileOf({ ...fields, photo })).toMatchObject({
    refused: true,
    code: 'FIELD_VALUE_INVALID',
    names: ['photo'],
  });
});
