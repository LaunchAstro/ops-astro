// SPDX-License-Identifier: AGPL-3.0-only
// The business's clients (C32), as the task's client field and the to-dos'
// client scope ask them, and one client's record (#2642), as the Clients
// screen opens Harbour Physio's:
// the client type's fields in its layout, some set and some not, with the
// history of billing email and lifecycle, and the services it takes, picked
// from the business's own (`service.list`). Every name and address is made up.

import type {
  ClientListResult,
  RecordGetResult,
  ServiceListResult,
} from '../../packages/core-wire/src/index.ts';
import { HARBOUR, MERIDIAN, MIA, NATHAN } from './made-up-access.ts';

const AT = '2026-09-24T03:00:00.000Z';

const SEO = { recordId: 's-seo', name: 'SEO' };
const WEBSITES = { recordId: 's-websites', name: 'Websites' };

const HARBOUR_RECORD: RecordGetResult = {
  ok: true,
  record: {
    recordId: HARBOUR.clientId,
    name: HARBOUR.name,
    revision: 3,
    archived: false,
    // #2643: no Xero contact pasted on Harbour's record.
    externalIds: [],
    fields: [
      { key: 'trading_name', label: 'Trading name', format: 'text', value: HARBOUR.name },
      { key: 'legal_name', label: 'Legal name', format: 'text', value: 'Harbour Physio Pty Ltd' },
      { key: 'abn', label: 'ABN', format: 'abn', value: null },
      { key: 'industry', label: 'Industry', format: 'text', value: 'Physiotherapy' },
      { key: 'website', label: 'Website', format: 'url', value: 'https://harbour.example.com' },
      {
        key: 'billing_email',
        label: 'Billing email',
        format: 'email',
        value: 'accounts@example.com',
        history: [
          {
            from: 'admin@example.com',
            to: 'accounts@example.com',
            by: NATHAN.name,
            byKind: 'person',
            at: AT,
          },
        ],
      },
      { key: 'owner', label: 'Owner', format: 'person', value: MIA.personId, history: [] },
      { key: 'lifecycle', label: 'Lifecycle', format: 'text', value: 'Active', history: [] },
      { key: 'monthly_value', label: 'Monthly value', format: 'money', value: 1500 },
    ],
  },
  contacts: [],
  services: [SEO],
  brandVoiceRecordId: null,
};

/** The client reads the harness answers. */
export const CLIENT_READS: {
  readonly 'client.list': ClientListResult;
  readonly 'record.get': RecordGetResult;
  readonly 'service.list': ServiceListResult;
} = {
  'client.list': { ok: true, clients: [HARBOUR, MERIDIAN] },
  'record.get': HARBOUR_RECORD,
  'service.list': { ok: true, services: [SEO, WEBSITES] },
};
