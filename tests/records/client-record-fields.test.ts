// SPDX-License-Identifier: AGPL-3.0-only
/* eslint-disable max-lines-per-function -- one suite of format cases, in order */
//
// #2642: the client preset's fields, held two ways, are one list. The code
// (`client-fields.ts`) gives each its format and layout place; migration
// 20261208020000 writes the field rows. And each format's check: the value a
// person types is stored as the field means it, or refused with a sentence
// saying what the field takes. No database.

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  checkValue,
  CLIENT_FIELDS,
  formatOf,
  isAbn,
  layoutRank,
  showsHistory,
} from '../../packages/core-records/src/clients/client-fields.ts';

const MIGRATION = readFileSync('migrations/20261208020000_client_records.sql', 'utf8');

/** The `(key, label, value_type)` rows of the migration's field list. */
const migrated = [...MIGRATION.matchAll(/^\s*\('([a-z_]+)', '([^']+)', '([a-z]+)'\)/gmu)].map(
  ([, key, label, valueType]) => ({ key, label, valueType }),
);

const stored = (key: string, valueType: string, sent: unknown): unknown => {
  const checked = checkValue(key, valueType, sent);
  return checked.ok ? checked.value : `refused: ${checked.fix}`;
};

describe('the client preset fields', () => {
  it('the code and the migration carry the same fields, labels and value types, in layout order', () => {
    expect(migrated).toEqual(
      CLIENT_FIELDS.map(({ key, label, valueType }) => ({ key, label, valueType })),
    );
    expect(CLIENT_FIELDS.map((field) => layoutRank(field.key))).toEqual(
      CLIENT_FIELDS.map((_, at) => at),
    );
  });

  it('R-CRM-3: billing email, owner and lifecycle show their history, and no other field does', () => {
    expect(CLIENT_FIELDS.filter((field) => showsHistory(field.key)).map((f) => f.key)).toEqual([
      'billing_email',
      'owner',
      'lifecycle',
    ]);
  });

  it('RC-21: a field the preset does not describe takes its value type, and sits after the preset', () => {
    expect(formatOf('referral_partner', 'text')).toBe('text');
    expect(formatOf('visits', 'numeric')).toBe('number');
    expect(formatOf('renewal', 'timestamptz')).toBe('date');
    expect(formatOf('account_manager', 'uuid')).toBe('person');
    expect(layoutRank('referral_partner')).toBe(CLIENT_FIELDS.length);
  });
});

describe('each format, checked', () => {
  it('an ABN passes the ATO check digit, stored as eleven digits', () => {
    expect(isAbn('12100000691')).toBe(true);
    expect(isAbn('12100000692')).toBe(false);
    expect(stored('abn', 'text', ' 12 100 000 691 ')).toBe('12100000691');
    expect(stored('abn', 'text', '1210000069')).toMatch(/^refused: .*11-digit ABN/u);
  });

  it('an email, a phone number and a date are checked by shape', () => {
    expect(stored('billing_email', 'text', 'accounts@example.com')).toBe('accounts@example.com');
    expect(stored('billing_email', 'text', 'accounts at clinic')).toMatch(/^refused/u);
    expect(stored('phone', 'text', '+61 7 4700 0000')).toBe('+61 7 4700 0000');
    expect(stored('phone', 'text', '123')).toMatch(/^refused/u);
    expect(stored('client_since', 'timestamptz', '2026-02-30')).toMatch(/^refused/u);
    expect(stored('client_since', 'timestamptz', '2026-02-28')).toBe('2026-02-28');
  });

  it('a website is an http or https address with a host, given https when typed bare, never sign-in details', () => {
    expect(stored('website', 'text', 'clinic.example.com.au')).toBe(
      'https://clinic.example.com.au',
    );
    expect(stored('website', 'text', 'http://clinic.example')).toBe('http://clinic.example');
    for (const bad of [
      'javascript:alert(1)',
      'ftp://clinic.example',
      'https://localhost',
      'https://a:b@example.com',
    ]) {
      expect(stored('website', 'text', bad), bad).toMatch(/^refused/u);
    }
  });

  it('money is dollars and cents, never negative', () => {
    expect(stored('monthly_value', 'numeric', '1500.50')).toBe(1500.5);
    expect(stored('monthly_value', 'numeric', 1500)).toBe(1500);
    expect(stored('monthly_value', 'numeric', -1)).toMatch(/^refused/u);
    expect(stored('monthly_value', 'numeric', 1.005)).toMatch(/^refused/u);
  });

  it('S2650-1: any amount of whole cents is money, however binary floating point holds it', () => {
    for (const [sent, kept] of [
      [19.99, 19.99],
      ['19.99', 19.99],
      [0.29, 0.29],
      ['0.29', 0.29],
      [1234567.89, 1234567.89],
      ['0.07', 0.07],
    ] as const) {
      expect(stored('monthly_value', 'numeric', sent), String(sent)).toBe(kept);
    }
    for (const sent of [19.999, '0.291', 0.001]) {
      expect(stored('monthly_value', 'numeric', sent), String(sent)).toMatch(/^refused/u);
    }
  });

  it('null or an empty value clears a field; text is one line of at most 500, an address up to 1,000', () => {
    expect(stored('tier', 'text', null)).toBeNull();
    expect(stored('tier', 'text', '   ')).toBeNull();
    expect(stored('monthly_value', 'numeric', '')).toBeNull();
    expect(stored('tier', 'text', 'Gold\nPlatinum')).toMatch(/^refused/u);
    expect(stored('tier', 'text', 'x'.repeat(501))).toMatch(/^refused/u);
    expect(stored('address', 'text', `1 Main St\nTownsville QLD 4810`)).toBe(
      '1 Main St\nTownsville QLD 4810',
    );
    expect(stored('address', 'text', 'x'.repeat(1001))).toMatch(/^refused/u);
    expect(stored('tier', 'text', 'Gold\u0000')).toMatch(/^refused/u);
    expect(stored('tier', 'text', 42)).toMatch(/^refused/u);
  });
});
