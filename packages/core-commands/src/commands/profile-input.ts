// SPDX-License-Identifier: AGPL-3.0-only
import type { StaffProfile } from '../../../core-wire/src/index.ts';
import { refuseCommand, type CommandRefusal } from './refusal.ts';
import { readableText, storableText } from './values.ts';

export type ProfileInput = Pick<StaffProfile, 'name' | 'pronunciation' | 'about' | 'photo'> & {
  readonly timeZone: string;
};

const FIELDS = new Set(['name', 'pronunciation', 'about', 'photo', 'timeZone']);
const JPEG = 'data:image/jpeg;base64,';

/** Each table in a segment body, walked to its exact end: at least one, no bytes over. */
function tables(body: Buffer, size: (at: number) => number | false): boolean {
  let at = 0;
  while (at < body.length) {
    const next = size(at);
    if (next === false || next <= at) return false;
    at = next;
  }
  return body.length > 0 && at === body.length;
}

// Quantisation: precision 0 or 1 (64 or 128 bytes), table 0 to 3.
const quantised = (body: Buffer): boolean =>
  tables(body, (at) => {
    const [precision, table] = [(body[at] ?? 0) >> 4, (body[at] ?? 0) & 15];
    return precision <= 1 && table <= 3 && at + 1 + (precision === 1 ? 128 : 64);
  });

// Huffman: class 0 or 1, table 0 to 3, 16 counts then 1 to 256 symbols.
const huffman = (body: Buffer): boolean =>
  tables(body, (at) => {
    const [kind, table] = [(body[at] ?? 0) >> 4, (body[at] ?? 0) & 15];
    let symbols = 0;
    for (let i = 1; i <= 16; i++) symbols += body[at + i] ?? 256;
    return kind <= 1 && table <= 3 && symbols > 0 && symbols <= 256 && at + 17 + symbols;
  });

// Baseline frame: 8-bit, 112 by 112, one or three components of three bytes each.
const frame = (body: Buffer): boolean =>
  body.length >= 6 &&
  body[0] === 8 &&
  body.readUInt16BE(1) === 112 &&
  body.readUInt16BE(3) === 112 &&
  (body[5] === 1 || body[5] === 3) &&
  body.length === 6 + 3 * (body[5] ?? 0);

// Scan header: one to three components of two bytes, then three spectral bytes.
const scanHead = (body: Buffer): boolean =>
  (body[0] ?? 0) >= 1 && (body[0] ?? 0) <= 3 && body.length === 4 + 2 * (body[0] ?? 0);

// Entropy-coded data ends with EOI; inside it 0xff is escaped as 0xff00 or is a restart marker.
function entropy(image: Buffer, from: number): boolean {
  for (let i = from; i < image.length - 2; i++) {
    if (image[i] === 0xff && image[++i] !== 0 && ((image[i] ?? 0) & 0xf8) !== 0xd0) return false;
  }
  return image.length - from > 2 && image.readUInt16BE(image.length - 2) === 0xffd9;
}

const DROPPED = (marker: number): boolean =>
  marker === 0xffe1 || (marker >= 0xffe3 && marker <= 0xffef) || marker === 0xfffe;

// Accept a 112 pixel baseline JPEG only, each table and header checked for its
// own shape. Walk the segment lengths so metadata cannot impersonate a frame
// header. Exif (so any location), Photoshop and other application blocks and
// comments, which WebKit's canvas writes, are dropped, not stored; JFIF and ICC
// are kept. Bytes after the image or an unknown segment refuse it. The page
// only ever draws the result in an img.
function thumbnail(value: unknown): string | false {
  if (typeof value !== 'string' || value.length > 32768 || !value.startsWith(JPEG)) return false;
  const encoded = value.slice(JPEG.length);
  const image = Buffer.from(encoded, 'base64');
  if (image.length < 4 || image.toString('base64') !== encoded || image.readUInt16BE() !== 0xffd8)
    return false;
  const kept: Buffer[] = [image.subarray(0, 2)];
  const seen = new Set<number>();
  for (let at = 2; at + 4 <= image.length;) {
    const marker = image.readUInt16BE(at);
    const next = at + 2 + image.readUInt16BE(at + 2);
    if (next < at + 4 || next > image.length) return false;
    const body = image.subarray(at + 4, next);
    if (marker === 0xffda) {
      const ready = [0xffc0, 0xffdb, 0xffc4].every((one) => seen.has(one));
      if (!ready || !scanHead(body) || !entropy(image, next)) return false;
      return JPEG + Buffer.concat([...kept, image.subarray(at)]).toString('base64');
    }
    const shaped =
      (marker === 0xffc0 && !seen.has(marker) && frame(body)) ||
      (marker === 0xffdb && quantised(body)) ||
      (marker === 0xffc4 && huffman(body)) ||
      (marker === 0xffdd && body.length === 2) ||
      marker === 0xffe0 ||
      marker === 0xffe2;
    if (!shaped && !DROPPED(marker)) return false;
    if (shaped) kept.push(image.subarray(at, next));
    seen.add(marker);
    at = next;
  }
  return false;
}

function validZone(zone: unknown): zone is string {
  if (typeof zone !== 'string' || !/^[A-Za-z][A-Za-z0-9_+/-]{0,99}$/u.test(zone)) return false;
  try {
    return Boolean(new Intl.DateTimeFormat('en-AU', { timeZone: zone }).resolvedOptions().timeZone);
  } catch {
    return false;
  }
}

function text(value: unknown, limit: number): value is string {
  return typeof value === 'string' && value.length <= limit && storableText(value);
}

const invalid = (field: string, fix: string) =>
  refuseCommand('FIELD_VALUE_INVALID', [field], [fix]);

export function profileOf(body: Readonly<Record<string, unknown>>): ProfileInput | CommandRefusal {
  const unknown = Object.keys(body).filter((field) => !FIELDS.has(field));
  if (unknown.length > 0)
    return refuseCommand('COMMAND_BODY_INVALID', unknown, ['Send only your own profile fields.']);
  const { name, pronunciation, about, photo, timeZone } = body;
  // Shown to colleagues on one line: no line breaks, controls or reordering marks.
  if (!text(name, 80) || !name.trim() || !readableText(name))
    return invalid('name', 'Use a display name of 1 to 80 characters.');
  if (!text(pronunciation, 100) || !readableText(pronunciation))
    return invalid('pronunciation', 'Use up to 100 characters for pronunciation.');
  if (!text(about, 300) || !about.split('\n').every((line) => readableText(line)))
    return invalid('about', 'Use up to 300 characters for About me.');
  const stored = photo === null ? null : thumbnail(photo);
  if (stored === false)
    return invalid('photo', 'Choose a photo to make a 112 pixel square JPEG thumbnail.');
  if (!validZone(timeZone))
    return invalid('timeZone', 'Use a time zone such as Australia/Brisbane.');
  return {
    name: name.trim(),
    pronunciation: pronunciation.trim(),
    about: about.trim(),
    photo: stored,
    timeZone,
  };
}
