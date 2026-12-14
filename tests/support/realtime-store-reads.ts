// SPDX-License-Identifier: AGPL-3.0-only

import { createHash } from 'node:crypto';

// Read by a person: these catalogue checks only select from pg_db_role_setting
// (search_path, lo_compat_privileges and PostgREST schema settings) and write
// no setting. Pinned by content, so any edit loses the exemption.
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
]);
/** Whether this migration's content is the one a person read. */
export const reviewed = (name: string, sql: string): boolean =>
  storeReadsReviewed.get(name) === createHash('sha256').update(sql).digest('hex');
