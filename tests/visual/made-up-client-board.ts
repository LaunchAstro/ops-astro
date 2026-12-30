// SPDX-License-Identifier: AGPL-3.0-only
// Made-up board rows, separate from the dock's smaller client.list answer.
import type { ClientBoardResult } from '../../packages/core-wire/src/views-client-board.ts';
import { HARBOUR, MERIDIAN } from './made-up-access.ts';
import { LEAD_ROWS } from './made-up-leads.ts';

export const CLIENT_BOARD: ClientBoardResult = {
  ok: true,
  clients: [
    ...LEAD_ROWS,
    {
      clientId: HARBOUR.clientId,
      name: HARBOUR.name,
      industry: 'Physiotherapy',
      lifecycle: 'Active',
      type: 'Retainer',
      mainContact: 'Alex Example',
      source: null,
      campaign: null,
      tags: ['Allied health'],
      services: ['SEO'],
      monthlyValue: 1500,
      open: 3,
      createdAt: '2026-09-24T03:00:00.000Z',
    },
    {
      clientId: MERIDIAN.clientId,
      name: MERIDIAN.name,
      industry: 'Consulting',
      lifecycle: 'Active',
      type: 'Business',
      mainContact: null,
      source: null,
      campaign: null,
      tags: ['Priority'],
      services: ['Websites'],
      monthlyValue: 2700,
      open: 1,
      createdAt: '2026-09-24T03:00:00.000Z',
    },
  ],
};
