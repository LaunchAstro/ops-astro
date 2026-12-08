// SPDX-License-Identifier: AGPL-3.0-only
//
// The lines a contact's card writes, checked before anything is locked
// (CS-7.10, register 37): the name (on the `people` row), the person type's
// fields (job title, how to reach them, photo), email and phone (observed
// identifiers) and the role (on the contact link). A refusal names the line
// and says how to fix it; nothing is written for a refused request.

import { refuseCommand, type CommandRefusal } from '../register.ts';
import { normaliseIdentifier, type IdentifierKind } from '../identity/identifier-resolution.ts';

/** Every line a contact's card carries, keyed as the request sends it. */
export const CONTACT_LINES = [
  'name',
  'job_title',
  'how_to_reach',
  'photo',
  'email',
  'phone',
  'role',
] as const;

export type ContactLine = (typeof CONTACT_LINES)[number];

/** The person type's fields: the lines kept in the person record's `data`. */
export const PERSON_DATA_LINES: readonly ContactLine[] = ['job_title', 'how_to_reach', 'photo'];

/** The lines kept as observed identifiers, with the kind each is. */
export const IDENTIFIER_LINES: Readonly<Partial<Record<ContactLine, IdentifierKind>>> = {
  email: 'email',
  phone: 'phone',
};

/** A checked value: trimmed, or null to clear the line. Email and phone carry their normal form. */
export interface CheckedLine {
  readonly value: string | null;
  readonly normal: string | null;
}

export type CheckedLines = ReadonlyMap<ContactLine, CheckedLine>;

const ADDRESS = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;
const PHONE = /^\+?[\d\s().-]+$/u;
// Postgres text refuses a NUL, and a lone surrogate is no character at all.
const UNSTORABLE = /[\0\p{Surrogate}]/u;

interface Rule {
  readonly max: number;
  readonly fix: string;
  readonly test?: (value: string) => boolean;
}

const isHttps = (value: string): boolean => {
  try {
    return new URL(value).protocol === 'https:';
  } catch {
    return false;
  }
};

const phoneDigits = (value: string): number => value.replaceAll(/\D/gu, '').length;

const RULES: Readonly<Record<ContactLine, Rule>> = {
  name: { max: 200, fix: "Send the person's name, 1 to 200 characters." },
  job_title: { max: 200, fix: 'Send a job title of up to 200 characters, or null to clear it.' },
  how_to_reach: { max: 500, fix: 'Send how to reach them in up to 500 characters, or null.' },
  photo: { max: 2048, fix: 'Send an https address of the photo, or null.', test: isHttps },
  email: {
    max: 254,
    fix: 'Send one email address, or null to retire the current one.',
    test: (value) => ADDRESS.test(value),
  },
  phone: {
    max: 40,
    fix: 'Send a phone number of 6 to 15 digits, or null to retire the current one.',
    test: (value) => PHONE.test(value) && phoneDigits(value) >= 6 && phoneDigits(value) <= 15,
  },
  role: { max: 80, fix: "Send the person's role at this client, 1 to 80 characters, or null." },
};

const isLine = (key: string): key is ContactLine =>
  (CONTACT_LINES as readonly string[]).includes(key);

const invalid = (key: string, fix: string): CommandRefusal =>
  refuseCommand('FIELD_VALUE_INVALID', [key], [fix]);

/** One line checked, or its refusal naming it with the fix. */
export function checkLine(key: ContactLine, sent: unknown): CheckedLine | CommandRefusal {
  const rule = RULES[key];
  if (sent === null || (typeof sent === 'string' && sent.trim() === '')) {
    return key === 'name' ? invalid(key, rule.fix) : { value: null, normal: null };
  }
  if (typeof sent !== 'string') return invalid(key, rule.fix);
  const value = sent.trim();
  if (
    value.length > rule.max ||
    UNSTORABLE.test(value) ||
    (rule.test !== undefined && !rule.test(value))
  ) {
    return invalid(key, rule.fix);
  }
  const kind = IDENTIFIER_LINES[key];
  return { value, normal: kind === undefined ? null : normaliseIdentifier(kind, value) };
}

/**
 * Every sent line checked, in key order, or the first refusal. A key that is
 * not a contact line is refused by name, never dropped. Creating needs a name;
 * a change needs at least one line.
 */
export function checkLines(
  sent: unknown,
  creating: boolean,
):
  | { readonly ok: true; readonly lines: CheckedLines }
  | { readonly ok: false; readonly refusal: CommandRefusal } {
  if (typeof sent !== 'object' || sent === null || Array.isArray(sent)) {
    return { ok: false, refusal: invalid('fields', 'Send fields as an object of card lines.') };
  }
  const entries = Object.entries(sent).toSorted(([a], [b]) => a.localeCompare(b));
  const lines = new Map<ContactLine, CheckedLine>();
  for (const [key, value] of entries) {
    if (!isLine(key)) {
      return {
        ok: false,
        refusal: refuseCommand('FIELD_UNKNOWN', [key], [`Send only ${CONTACT_LINES.join(', ')}.`]),
      };
    }
    const checked = checkLine(key, value);
    if ('refused' in checked) return { ok: false, refusal: checked };
    lines.set(key, checked);
  }
  if (creating && (lines.get('name')?.value ?? null) === null) {
    return { ok: false, refusal: invalid('name', RULES.name.fix) };
  }
  if (lines.size === 0) {
    return { ok: false, refusal: invalid('fields', 'Send at least one card line to change.') };
  }
  return { ok: true, lines };
}
