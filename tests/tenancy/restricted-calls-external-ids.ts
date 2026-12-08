// SPDX-License-Identifier: AGPL-3.0-only
//
// #2643's part of the restricted-calls contract (20261208110000): a record's
// outside ids (a client's Xero ContactID) and each set, replace and clear of
// one, kept with its old and new id. Gathered with the other parts in
// `restricted-calls-mandates.ts` and spread into the main lists; the seeds are
// spread into each suite's own. Apart from them to keep each under the line
// limit.

import { randomUUID } from 'node:crypto';

/**
 * Table grants: an id is set, replaced and cleared, so its row is written,
 * changed and removed; each change is written once and read, never changed or
 * removed.
 */
export const EXTERNAL_ID_GROUPS: readonly (readonly [string, string])[] = [
  ['siud', 'record_external_ids'],
  ['si', 'record_external_id_changes'],
];

/** A Xero ContactID, lower-cased, as the table's check asks. */
const CONTACT = (): string => randomUUID().toLowerCase();

/**
 * One id and one change per business at the full schema
 * (`restricted-calls.test.ts`): the journey pastes no Xero contact. On the
 * business's first record, by its first actor.
 */
export const EXTERNAL_ID_SEEDS: Readonly<Record<string, string>> = {
  'public.record_external_ids': `insert into public.record_external_ids
       (business_id, record_id, source_system, source_id, set_by_actor_id)
     select $1, r.id, 'xero', '${CONTACT()}', a.id
       from (select id from public.records where business_id = $1 order by id limit 1) r,
            (select id from public.actors where business_id = $1 order by id limit 1) a
     returning 1`,
  'public.record_external_id_changes': `insert into public.record_external_id_changes
       (business_id, record_id, source_system, old_source_id, new_source_id, operation_id,
        changed_by_actor_id)
     select $1, r.id, 'xero', null, '${CONTACT()}', gen_random_uuid(), a.id
       from (select id from public.records where business_id = $1 order by id limit 1) r,
            (select id from public.actors where business_id = $1 order by id limit 1) a
     returning 1`,
};

/** The same at each migration prefix (`restricted-calls-prefixes.test.ts`), foreign keys off. */
export const EXTERNAL_ID_PREFIX_SEEDS: Readonly<Record<string, Readonly<Record<string, unknown>>>> =
  {
    'public.record_external_ids': {
      record_id: randomUUID(),
      source_system: 'xero',
      source_id: CONTACT(),
      set_by_actor_id: randomUUID(),
    },
    'public.record_external_id_changes': {
      record_id: randomUUID(),
      source_system: 'xero',
      old_source_id: null,
      new_source_id: CONTACT(),
      operation_id: randomUUID(),
      changed_by_actor_id: randomUUID(),
    },
  };
