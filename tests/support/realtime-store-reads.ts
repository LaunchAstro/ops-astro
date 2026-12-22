// SPDX-License-Identifier: AGPL-3.0-only

import { createHash } from 'node:crypto';

// Reviewed catalogue reads: these checks only select from pg_db_role_setting
// (search_path, lo_compat_privileges and PostgREST schema settings). They never
// write setting stores; their local search_path is restored before returning.
// Pinned by content, so any edit loses the exemption.
export const storeReadsReviewed: ReadonlyMap<string, string> = new Map([
  [
    '20261211144531_api_roles_outside_public_policies_check.sql',
    'd787b7164b3d7144c8be71a03ccc315f2188809ba83da9d863f7e898e9e58bd9',
  ],
  [
    '20261213171414_api_roles_catalogue_state_check.sql',
    'ed84008ae7efde72a1a60e4b6e724c610e4d9489fdf5f3e0eb2cabd6faa5492f',
  ],
  [
    '20261213201527_api_roles_exposed_comments_check.sql',
    '3af6ad528d381803a6fcfd1ecadc686cdada0cf0b9fd3515ea31c4b74a80adc8',
  ],
  // Replacement of 20261211144531: lines 228–233 only inspect stored search_path.
  [
    '20261214065303_api_roles_outside_public_policies_live_domains_check.sql',
    'b94fc1ba8da55c49b7865188627b17c2b877e4c1efd900878c6892d37e4cc26c',
  ],
  // Replacement of 20261214065303: reads stored paths/API schema declarations for reachability.
  [
    '20261221045330_api_roles_outside_public_policies_live_receiver_check.sql',
    '69c987ee368fb4c4c0ed39e5a3888856ed692fd6ab9344a24ed67640253567b2',
  ],
  // Receiver helper proconfig is read to pin its fixed search_path, never written.
  [
    '20261221045329_live_receiver_role.sql',
    '05fdf879082dd32401ee9aead5f3a342029e8ec48abb8f5cc0645e977d6a2401',
  ],
]);
/** Whether this migration's content matches its reviewed version. */
export const reviewed = (name: string, sql: string): boolean =>
  storeReadsReviewed.get(name) === createHash('sha256').update(sql).digest('hex');
