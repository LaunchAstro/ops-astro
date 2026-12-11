// SPDX-License-Identifier: AGPL-3.0-only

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
