// SPDX-License-Identifier: AGPL-3.0-only
// Two made-up Leads, aged 2 and 21 days at the packet's fixed 26 September clock.
import type { ClientBoardRow } from '../../packages/core-wire/src/views-client-board.ts';

export const LEAD_ROWS: readonly ClientBoardRow[] = [
  {
    clientId: '70000000-0000-4000-8000-000000000001',
    name: 'Fresh Clinic',
    industry: 'Dental',
    lifecycle: 'Lead',
    type: 'Business',
    mainContact: 'Ada Example',
    source: null,
    campaign: null,
    tags: [],
    services: [],
    monthlyValue: null,
    open: 0,
    createdAt: '2026-09-24T00:00:00.000Z',
  },
  {
    clientId: '70000000-0000-4000-8000-000000000002',
    name: 'Stale Clinic',
    industry: 'Dental',
    lifecycle: '  l E aD ',
    type: 'Business',
    mainContact: 'Bea Example',
    source: null,
    campaign: null,
    tags: [],
    services: [],
    monthlyValue: null,
    open: 0,
    createdAt: '2026-09-05T00:00:00.000Z',
  },
];
