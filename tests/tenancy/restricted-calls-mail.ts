// SPDX-License-Identifier: AGPL-3.0-only
import { expect } from 'vitest';
import type { CatalogueFunction } from './restricted-calls-catalogue.ts';

export const MAIL_COLUMN_GRANTS: readonly { readonly from: string; readonly line: string }[] = [
  'lease_id',
  'lease_until',
  'next_pass_at',
  'cursor_business',
  'day_start',
  'day_reserved',
].map((column) => ({
  from: '20261211021215',
  line: `ops_astro_mail UPDATE ops.mail_control.${column}`,
}));

export function assertMailCloseTrigger(functions: readonly CatalogueFunction[]): void {
  const fn = functions.find((one) => one.signature === 'ops.close_mail_owner_test()');
  expect(fn?.definer).toBe(true);
  expect(fn?.trigger).toBe(true);
  expect(fn?.config).toStrictEqual(['search_path=pg_catalog, ops']);
  expect(fn?.firedBy).toStrictEqual([{ table: 'ops.mail_jobs', events: 'update' }]);
}
