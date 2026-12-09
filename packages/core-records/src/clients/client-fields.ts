// SPDX-License-Identifier: AGPL-3.0-only
//
// The `agency` preset's client fields (#2642; roadmap#980 answer 4, the full
// roadmap list): each field's format, its place in the record's layout, and
// whether the record shows its history. The field rows themselves are written
// by migration 20261208100000 (`client_record_type`), and
// `tests/records/client-record-fields.test.ts` holds this list and those rows
// alike.
//
// The preset describes the fields it ships. A field it does not describe (a
// business's own, or the conformance fixture's, RC-21) is still drawn and
// checked, by its definition's value type alone, so a new field needs no code
// change. Since migration 20261209201044 each definition also carries its kind,
// place and tracked mark, written from this list; the client record still
// draws from this list until it reads them from the definition.

import { isUuid } from '../tenancy/ids.ts';

/** How a field is drawn and checked. A field the preset does not describe takes its value type's. */
export type FieldFormat =
  | 'text'
  | 'long_text'
  | 'abn'
  | 'email'
  | 'url'
  | 'phone'
  | 'date'
  | 'money'
  | 'person'
  | 'number'
  | 'flag';

export interface PresetFieldFormat {
  readonly key: string;
  readonly label: string;
  readonly valueType: 'text' | 'timestamptz' | 'numeric' | 'uuid';
  readonly format: FieldFormat;
  /** The record shows this field's earlier values (R-CRM-3's tracked fields). */
  readonly history?: true;
}

/** The layout order: who the client is, how to reach them, then the relationship. */
export const CLIENT_FIELDS: readonly PresetFieldFormat[] = [
  { key: 'trading_name', label: 'Trading name', valueType: 'text', format: 'text' },
  { key: 'legal_name', label: 'Legal name', valueType: 'text', format: 'text' },
  { key: 'abn', label: 'ABN', valueType: 'text', format: 'abn' },
  { key: 'industry', label: 'Industry', valueType: 'text', format: 'text' },
  { key: 'address', label: 'Address', valueType: 'text', format: 'long_text' },
  { key: 'website', label: 'Website', valueType: 'text', format: 'url' },
  { key: 'phone', label: 'Phone', valueType: 'text', format: 'phone' },
  {
    key: 'billing_email',
    label: 'Billing email',
    valueType: 'text',
    format: 'email',
    history: true,
  },
  { key: 'client_type', label: 'Type', valueType: 'text', format: 'text' },
  { key: 'package', label: 'Package', valueType: 'text', format: 'text' },
  { key: 'client_since', label: 'Client since', valueType: 'timestamptz', format: 'date' },
  { key: 'onboarded', label: 'Onboarded', valueType: 'timestamptz', format: 'date' },
  { key: 'owner', label: 'Owner', valueType: 'uuid', format: 'person', history: true },
  { key: 'tier', label: 'Tier', valueType: 'text', format: 'text' },
  { key: 'lifecycle', label: 'Lifecycle', valueType: 'text', format: 'text', history: true },
  { key: 'source', label: 'Source', valueType: 'text', format: 'text' },
  { key: 'monthly_value', label: 'Monthly value', valueType: 'numeric', format: 'money' },
];

const BY_KEY = new Map(CLIENT_FIELDS.map((field) => [field.key, field]));

/** A field's format: the preset's, else its value type's. */
export function formatOf(key: string, valueType: string): FieldFormat {
  const described = BY_KEY.get(key);
  if (described !== undefined) return described.format;
  if (valueType === 'numeric') return 'number';
  if (valueType === 'timestamptz') return 'date';
  if (valueType === 'boolean') return 'flag';
  if (valueType === 'uuid') return 'person';
  return 'text';
}

/** Whether the record shows this field's history. */
export const showsHistory = (key: string): boolean => BY_KEY.get(key)?.history === true;

/** Where a field sits: the preset's order, then every other field by label. */
export function layoutRank(key: string): number {
  const at = CLIENT_FIELDS.findIndex((field) => field.key === key);
  return at === -1 ? CLIENT_FIELDS.length : at;
}

/** The value to store, `null` to clear, or the sentence saying what the field takes. */
export type Checked =
  { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly fix: string };

// jsonb and Postgres text refuse a NUL, and jsonb a lone surrogate.
const UNSTORABLE = /[\0\p{Surrogate}]/u;
const CLEAR: Checked = { ok: true, value: null };
const bad = (fix: string): Checked => ({ ok: false, fix });

/** The ATO's ABN check: the first digit less one, weighted, is a multiple of 89. */
export function isAbn(digits: string): boolean {
  if (!/^\d{11}$/u.test(digits)) return false;
  const weights = [10, 1, 3, 5, 7, 9, 11, 13, 15, 17, 19];
  const sum = [...digits].reduce(
    (total, digit, at) => total + (Number(digit) - (at === 0 ? 1 : 0)) * (weights[at] ?? 0),
    0,
  );
  return sum % 89 === 0;
}

function text(value: string, most: number, multiline: boolean): Checked {
  if (value.length > most) return bad(`Keep it to ${String(most)} characters.`);
  if (!multiline && /[\r\n]/u.test(value)) return bad('Keep it to one line.');
  return { ok: true, value };
}

function website(value: string): Checked {
  const typed = /^[a-z][a-z0-9+.-]*:\/\//iu.test(value) ? value : `https://${value}`;
  let address: URL;
  try {
    address = new URL(typed);
  } catch {
    return bad('Send a web address, such as https://example.com.au.');
  }
  const host = address.hostname;
  if (
    !['http:', 'https:'].includes(address.protocol) ||
    !host.includes('.') ||
    typed.length > 2048
  ) {
    return bad('Send a web address starting http:// or https://, such as https://example.com.au.');
  }
  if (address.username !== '' || address.password !== '') {
    return bad('Send a web address with no sign-in details in it.');
  }
  return { ok: true, value: typed };
}

function date(value: string): Checked {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(value);
  const day = match === null ? undefined : new Date(`${value}T00:00:00Z`);
  if (
    day === undefined ||
    Number.isNaN(day.getTime()) ||
    day.toISOString().slice(0, 10) !== value
  ) {
    return bad('Send a date as YYYY-MM-DD, such as 2026-12-08.');
  }
  return { ok: true, value };
}

function amount(value: unknown, money: boolean): Checked {
  const number = typeof value === 'string' && value.trim() !== '' ? Number(value.trim()) : value;
  if (typeof number !== 'number' || !Number.isFinite(number) || number < 0 || number > 1e12) {
    return bad(money ? 'Send an amount in dollars, such as 1500 or 1500.50.' : 'Send a number.');
  }
  // Whole cents compared as the two-place text, never as `number * 100`, which
  // binary floating point misses for amounts such as 19.99 (S2650-1).
  if (money && Number(number.toFixed(2)) !== number) {
    return bad('Send dollars and cents, at most two places after the point.');
  }
  return { ok: true, value: number };
}

function stringFormat(format: FieldFormat, value: string): Checked {
  switch (format) {
    case 'abn': {
      const digits = value.replaceAll(/\s/gu, '');
      return isAbn(digits)
        ? { ok: true, value: digits }
        : bad('Send the 11-digit ABN the business register shows; this one fails its check digit.');
    }
    case 'email':
      return value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(value)
        ? { ok: true, value }
        : bad('Send an email address, such as accounts@example.com.');
    case 'url':
      return website(value);
    case 'phone': {
      const digits = value.replaceAll(/\D/gu, '').length;
      return /^\+?[\d\s()-]+$/u.test(value) && digits >= 6 && digits <= 15 && value.length <= 30
        ? { ok: true, value }
        : bad('Send a phone number of 6 to 15 digits, such as 07 4700 0000 or +61 7 4700 0000.');
    }
    case 'date':
      return date(value);
    case 'person':
      return isUuid(value) ? { ok: true, value: value.toLowerCase() } : bad('Pick a team member.');
    case 'long_text':
      return text(value, 1000, true);
    default:
      return text(value, 500, false);
  }
}

/**
 * A sent value checked against its field's format: trimmed, and `null` or an
 * empty string clears the field. The owner field's person is checked against
 * the team by the caller, which can read the business's members.
 */
export function checkValue(key: string, valueType: string, sent: unknown): Checked {
  if (sent === null) return CLEAR;
  const format = formatOf(key, valueType);
  if (format === 'money' || format === 'number') {
    if (typeof sent === 'string' && sent.trim() === '') return CLEAR;
    return amount(sent, format === 'money');
  }
  if (format === 'flag')
    return typeof sent === 'boolean' ? { ok: true, value: sent } : bad('Send true or false.');
  if (typeof sent !== 'string') return bad('Send this field as text.');
  const value = sent.trim();
  if (value === '') return CLEAR;
  if (UNSTORABLE.test(value)) return bad('Remove the characters this field cannot store.');
  return stringFormat(format, value);
}
