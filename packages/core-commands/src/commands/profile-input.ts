// SPDX-License-Identifier: AGPL-3.0-only
import type { StaffProfile } from '../../../core-wire/src/index.ts';
import { refuseCommand, type CommandRefusal } from './refusal.ts';
import { storableText } from './values.ts';

export type ProfileInput = Pick<StaffProfile, 'name' | 'pronunciation' | 'about' | 'photo'> & {
  readonly timeZone: string;
};

const FIELDS = new Set(['name', 'pronunciation', 'about', 'photo', 'timeZone']);
const JPEG = 'data:image/jpeg;base64,';

// Accept the canvas thumbnail only. Walk the segment lengths so metadata cannot
// impersonate a frame header. Reject EXIF, comments and trailing payloads.
function thumbnail(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 32768 || !value.startsWith(JPEG)) return false;
  const encoded = value.slice(JPEG.length);
  const image = Buffer.from(encoded, 'base64');
  if (image.length < 4 || image.toString('base64') !== encoded || image.readUInt16BE() !== 0xffd8)
    return false;
  let framed = false;
  let quantised = false;
  let huffman = false;
  for (let at = 2; at + 4 <= image.length;) {
    const marker = image.readUInt16BE(at);
    const size = image.readUInt16BE(at + 2);
    const next = at + 2 + size;
    if (size < 2 || next > image.length) return false;
    if (marker === 0xffc0) {
      if (
        framed ||
        size < 11 ||
        image[at + 4] !== 8 ||
        image.readUInt16BE(at + 5) !== 112 ||
        image.readUInt16BE(at + 7) !== 112
      )
        return false;
      framed = true;
    } else if (marker === 0xffdb) quantised = true;
    else if (marker === 0xffc4) huffman = true;
    else if (marker === 0xffda) {
      if (!framed || !quantised || !huffman || size < 8 || next >= image.length - 2) return false;
      // In a single scan, entropy-coded 0xff bytes are escaped as 0xff00.
      for (let i = next; i < image.length - 2; i++) {
        if (image[i] === 0xff && image[++i] !== 0) return false;
      }
      return image.readUInt16BE(image.length - 2) === 0xffd9;
    } else if (marker !== 0xffe0 && marker !== 0xffe2) return false;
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
  if (!text(name, 80) || !name.trim() || /[\r\n]/u.test(name))
    return invalid('name', 'Use a display name of 1 to 80 characters.');
  if (!text(pronunciation, 100))
    return invalid('pronunciation', 'Use up to 100 characters for pronunciation.');
  if (!text(about, 300)) return invalid('about', 'Use up to 300 characters for About me.');
  if (photo !== null && !thumbnail(photo))
    return invalid('photo', 'Choose a photo to make a 112 pixel square JPEG thumbnail.');
  if (!validZone(timeZone))
    return invalid('timeZone', 'Use a time zone such as Australia/Brisbane.');
  return {
    name: name.trim(),
    pronunciation: pronunciation.trim(),
    about: about.trim(),
    photo,
    timeZone,
  };
}
