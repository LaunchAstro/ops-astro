// SPDX-License-Identifier: AGPL-3.0-only
//
// MP-14-10a's part of the restricted-calls contract (20261006080000): its table grants, column
// grants and the one function the application executes, spread into `restricted-calls-cases.ts`
// and `restricted-calls-catalogue.ts` beside the rest. Apart from them to keep both under the
// line limit. `PART_GROUPS` and `PART_UPDATES` gather it with #1531's part.

import {
  CARRIAGE_EXECUTES,
  CARRIAGE_GROUPS,
  CARRIAGE_UPDATES,
} from './restricted-calls-carriage.ts';
import { SITE_EXECUTES, SITE_GRANTS, SITE_GROUPS, SITE_UPDATES } from './restricted-calls-sites.ts';
import { CLIENT_RECORD_EXECUTES, CLIENT_RECORD_GROUPS } from './restricted-calls-client-records.ts';
import {
  CLIENT_REFERENCE_GROUPS,
  CLIENT_REFERENCE_UPDATES,
} from './restricted-calls-client-references.ts';
import { EXTERNAL_ID_GROUPS } from './restricted-calls-external-ids.ts';
import {
  LIVE_LINK_EXECUTES,
  LIVE_LINK_GROUPS,
  LIVE_LINK_REVOKED,
} from './restricted-calls-live-links.ts';
import { LOGIN_UPDATES } from './restricted-calls-logins.ts';
import { SIGN_IN_EXECUTES, SIGN_IN_GRANTS } from './restricted-calls-sign-in.ts';
import { TRACE_GRANTS } from './restricted-calls-trace.ts';

/**
 * Table grants: a class's record is read and its revision bumped by column grant; a mandate is
 * filed by its own columns and revoked by column grant, never edited.
 */
export const MANDATE_GROUPS: readonly (readonly [string, string])[] = [
  ['s', 'graduation_classes'],
  ['si', 'standing_mandates'],
  // 20261028040000 (#1427): a draft is bound to the mandate it filed, once.
  ['si', 'standing_mandate_drafts'],
];

/** Executed: a mandate's word list checked whole, in its check constraint. */
export const MANDATE_EXECUTES: readonly string[] = [
  'public.standing_mandate_words_known',
  // 20261028040000 (#1427): a filing's identity, judged by the command and by the insert trigger.
  'public.standing_mandate_live_filing',
];

/**
 * Update: promoting and demoting serialise on a class's revision; a mandate is revoked,
 * never edited.
 */
export const MANDATE_UPDATES = [
  { table: 'public.graduation_classes', from: '20261006080000', columns: ['revision'] },
  {
    table: 'public.standing_mandates',
    from: '20261006080000',
    columns: ['revision', 'revoked_at', 'revoked_by_actor_id'],
  },
] as const;

/**
 * Insert granted column by column. A mandate's `created_at` is the database's, and it is
 * filed live, at revision 1.
 */
export const INSERT_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  'public.standing_mandates': [
    ...'authored_by_actor_id business_id ceiling_minor classes client_id currency'.split(' '),
    ...'expires_at graduation_class id label refuses'.split(' '),
  ],
  'public.standing_mandate_drafts': ['business_id', 'client_id', 'draft_id', 'mandate_id'],
};

/** The insert grants above as role column grants: a mandate is filed with its own columns. */
export const MANDATE_GRANTS: readonly { readonly from: string; readonly line: string }[] = [
  ...(INSERT_COLUMNS['public.standing_mandates'] ?? []).map((column) => ({
    from: '20261006080000',
    line: `ops_astro_app INSERT public.standing_mandates.${column}`,
  })),
  ...(INSERT_COLUMNS['public.standing_mandate_drafts'] ?? []).map((column) => ({
    from: '20261028040000',
    line: `ops_astro_app INSERT public.standing_mandate_drafts.${column}`,
  })),
];

/** Every part's role column grants: the mandates', the trace export's (#1708) and sign-in's (#2717). */
export const PART_GRANTS: readonly { readonly from: string; readonly line: string }[] = [
  ...MANDATE_GRANTS,
  ...TRACE_GRANTS,
  ...SIGN_IN_GRANTS,
  ...SITE_GRANTS,
  // 20261223062700 (#681): the owner stamp reads a membership for share as the decision path.
  {
    from: '20261223062700',
    line: 'ops_astro_decision_path UPDATE public.memberships.joined_at',
  },
  // 20261223100500 (#3697): a renewal moves the expiry, and reads its lease for update.
  {
    from: '20261223100500',
    line: 'ops_astro_delegation_path UPDATE public.delegations.expires_at',
  },
  {
    from: '20261223100500',
    line: 'ops_astro_delegation_path UPDATE public.leases.released_at',
  },
];

/**
 * This part, #1531's (`restricted-calls-carriage.ts`), C80's party sites
 * (`restricted-calls-sites.ts`), #2642's client records
 * (`restricted-calls-client-records.ts`), #2643's outside ids
 * (`restricted-calls-external-ids.ts`) and, for updates, #1734's logins
 * (`restricted-calls-logins.ts`), as the main lists spread them.
 */
export const PART_GROUPS: readonly (readonly [string, string])[] = [
  ...MANDATE_GROUPS,
  ...CARRIAGE_GROUPS,
  ...SITE_GROUPS,
  ...CLIENT_RECORD_GROUPS,
  ...CLIENT_REFERENCE_GROUPS,
  ...EXTERNAL_ID_GROUPS,
  ...LIVE_LINK_GROUPS,
  // 20261223062700 (#681): a decision is written by record_gate_decision alone.
  ['s', 'gate_decisions'],
  // 20261223094500 (#3698): a grant is written by issue_grant alone, and revoked by column grant.
  ['s', 'grants'],
  // 20261223100500 (#3697): a delegation is written by mint_delegation alone, renewed by renew_delegation
  // and ended by column grant.
  ['s', 'delegations'],
  // 20261223103000 (#3699): an identity is written by its kind's function alone, and named and ended by
  // column grant.
  ['s', 'actors'],
];
export const PART_EXECUTES: readonly string[] = [
  ...MANDATE_EXECUTES,
  ...CARRIAGE_EXECUTES,
  ...SITE_EXECUTES,
  ...CLIENT_RECORD_EXECUTES,
  ...SIGN_IN_EXECUTES,
  ...LIVE_LINK_EXECUTES,
  // 20261223062700 (#681): the decision path, the one way a gate decision is written.
  'public.record_gate_decision',
  // 20261223094500 (#3698): the grant path, the one way a grant is written.
  'public.issue_grant',
  // 20261223100500 (#3697): the delegation path, the one way a delegation is written or renewed.
  'public.mint_delegation',
  'public.renew_delegation',
  // 20261223103000 (#3699): the identity paths, the one way each kind of actor is written.
  'public.create_agent_actor',
  'public.create_person_actor',
  'public.create_worker_actor',
];
export const PART_UPDATES: readonly {
  readonly table: string;
  readonly from: string;
  readonly columns: readonly string[];
}[] = [
  ...MANDATE_UPDATES,
  ...CARRIAGE_UPDATES,
  ...SITE_UPDATES,
  ...LOGIN_UPDATES,
  ...CLIENT_REFERENCE_UPDATES,
  // 20261223094500 (#3698): a grant is revoked, once, and nothing else of it is changed.
  { table: 'public.grants', from: '20261223094500', columns: ['revoked_at'] },
  // 20261223100500 (#3697): a delegation is ended, once, and nothing else of it is changed.
  {
    table: 'public.delegations',
    from: '20261223100500',
    columns: ['revocation_cause', 'revoked_at', 'settled_at'],
  },
  // 20261223103000 (#3699): an identity is named and ended, and nothing else of it is changed.
  {
    table: 'public.actors',
    from: '20261223103000',
    columns: ['active', 'deactivated_at', 'display_name'],
  },
];

/** Grants a part's migration takes back, keyed by table: the live links' (#2708). */
export const PART_REVOKED: typeof LIVE_LINK_REVOKED = {
  ...LIVE_LINK_REVOKED,
  // 20261223062700 takes back insert: record_gate_decision writes a decision.
  'public.gate_decisions': { from: '20261223062700', letters: 'i' },
  // 20261223094500 takes back insert and update: issue_grant writes a grant.
  'public.grants': { from: '20261223094500', letters: 'iu' },
  // 20261223100500 takes back insert and update: mint_delegation writes a delegation.
  'public.delegations': { from: '20261223100500', letters: 'iu' },
  // 20261223103000 takes back insert, update and delete: each kind's function writes an identity.
  'public.actors': { from: '20261223103000', letters: 'iud' },
};
