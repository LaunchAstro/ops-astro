// SPDX-License-Identifier: AGPL-3.0-only
import type { StaffProfile } from '../../../core-wire/src/index.ts';
import { refuseCommand, type CommandRefusal } from './refusal.ts';
import { thumbnail } from './profile-photo.ts';
import { readableText, storableText } from './values.ts';

export type ProfileInput = Pick<StaffProfile, 'name' | 'pronunciation' | 'about' | 'photo'> & {
  readonly timeZone: string;
};

const FIELDS = new Set(['name', 'pronunciation', 'about', 'photo', 'timeZone']);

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
