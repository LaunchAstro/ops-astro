// SPDX-License-Identifier: AGPL-3.0-only
import type { RecordContactView } from '../../packages/core-wire/src/index.ts';

export const CONTACTS: readonly RecordContactView[] = [
  ['Ruth Park', 'Office manager', 'ruth@example.test', '07 4771 1234'],
  ['Lee Wong', 'Buyer', null, null],
  ['Mo Diaz', 'Accounts', null, null],
  ['Ada Quinn', 'Owner', null, null],
].map(([name, role, email, phone], index) => ({
  personId: `00000000-0000-4000-8000-0000000000a${String(index + 1)}`,
  name: name ?? '',
  role: role ?? null,
  email: email ?? null,
  phone: phone ?? null,
  isMain: index === 0,
  revision: 1,
  startedAt: '2026-12-01T00:00:00.000Z',
  lines: [],
}));
