// SPDX-License-Identifier: AGPL-3.0-only
import { z } from 'zod';
import { invalid } from './operands.ts';
import type { CommandRefusal } from './refusal.ts';

const text = z.string().trim().max(10_000).optional();
const SHAPE = {
  name: z.string().trim().min(1).max(200),
  lifecycle: text,
  industry: text,
  website: text,
  type: text,
  package: text,
  monthly_value: text,
  services: text,
  tags: text,
  main_contact_name: text,
  main_contact_email: text,
  main_contact_phone: text,
  main_contact_role: text,
  abn: text,
  legal_name: text,
  address: text,
  source: text,
  external_key: z.string().trim().max(500).optional(),
};

export type ImportRow = Readonly<
  { name: string } & Partial<
    Record<
      | 'lifecycle'
      | 'industry'
      | 'website'
      | 'type'
      | 'package'
      | 'monthly_value'
      | 'services'
      | 'tags'
      | 'main_contact_name'
      | 'main_contact_email'
      | 'main_contact_phone'
      | 'main_contact_role'
      | 'abn'
      | 'legal_name'
      | 'address'
      | 'source'
      | 'external_key',
      string | undefined
    >
  >
>;
const ROW: z.ZodType<ImportRow> = z.strictObject(SHAPE);

export function importRow(
  value: unknown,
): { readonly row: ImportRow } | { readonly refusal: CommandRefusal } {
  const parsed = ROW.safeParse(value);
  if (parsed.success) return { row: parsed.data };
  const field = parsed.error.issues[0]?.path[0];
  const key = typeof field === 'string' && Object.hasOwn(SHAPE, field) ? field : 'row';
  return {
    refusal: invalid(
      key,
      key === 'name'
        ? 'Name the client in 1 to 200 characters.'
        : `Check ${key}: send only recognised CSV columns as text, with an external key of at most 500 characters.`,
    ),
  };
}

const FACTS = {
  lifecycle: 'lifecycle',
  industry: 'industry',
  website: 'website',
  type: 'client_type',
  package: 'package',
  monthly_value: 'monthly_value',
  abn: 'abn',
  legal_name: 'legal_name',
  address: 'address',
  source: 'source',
} as const;

export function clientFacts(row: ImportRow): Readonly<Record<string, string>> {
  return Object.fromEntries(
    Object.entries(FACTS).flatMap(([column, key]) => {
      const value = row[column as keyof typeof FACTS];
      return value === undefined || value === '' ? [] : [[key, value]];
    }),
  );
}
export function contactFacts(row: ImportRow): Readonly<Record<string, string>> {
  return Object.fromEntries(
    [
      ['name', row.main_contact_name],
      ['email', row.main_contact_email],
      ['phone', row.main_contact_phone],
      ['role', row.main_contact_role],
    ].flatMap(([key, value]) => (value === undefined || value === '' ? [] : [[key, value]])),
  );
}

export const importNames = (value: string | undefined): readonly string[] => [
  ...new Set(
    (value ?? '')
      .split(';')
      .map((one) => one.trim())
      .filter((one) => one !== ''),
  ),
];
