// SPDX-License-Identifier: AGPL-3.0-only
//
// Which API-role checks the runner runs again before commit, when a later check
// says it replaces an earlier one (`-- supersedes: <id>` in its leading comments).
// The replaced check stays in the ledger and in the supplied list; only its
// final re-run is skipped, and only when its replacement is supplied too.

import { expect, it } from 'vitest';
import {
  reachChecks,
  readMigrations,
  type Migration,
} from '../../packages/core-records/src/tenancy/migrate.ts';
import { syntheticMigration } from '../support/prefix-harness.ts';

const CHECK_SQL = 'do $$ begin null; end $$;';
const old = syntheticMigration('20261211144531_api_roles_outside_check', CHECK_SQL);
const other = syntheticMigration('20261212000000_api_roles_other_check', CHECK_SQL);
const plain = syntheticMigration('20261213000000_live_receiver_role', 'select 1;');
const replacement = syntheticMigration(
  '20261213214708_api_roles_live_check',
  `-- SPDX-License-Identifier: AGPL-3.0-only
--
-- supersedes: 20261211144531
--
-- The same check with one pin changed.
${CHECK_SQL}`,
);
/** The versions the runner would run again, for a list with no ledger. */
const replayed = (list: readonly Migration[]): string[] =>
  reachChecks(list, new Map()).map((m) => m.version);

it('skips a check whose replacement is supplied, and keeps every other check', () => {
  expect(replayed([old, other, plain, replacement])).toStrictEqual([
    other.version,
    replacement.version,
  ]);
});

it('runs the old check while its replacement is not supplied (an earlier prefix)', () => {
  expect(replayed([old, other, plain])).toStrictEqual([old.version, other.version]);
});

it('still refuses a ledger check missing from the list, even a replaced one', () => {
  const ledger = new Map([[old.version, old.checksum]]);
  expect(() => reachChecks([other, plain, replacement], ledger)).toThrow(
    /applied reach check 20261211144531_api_roles_outside_check is missing/u,
  );
});

it('follows a chain: a replacement replaced in turn is skipped too', () => {
  const third = syntheticMigration(
    '20261214000000_api_roles_third_check',
    `-- supersedes: 20261213214708\n${CHECK_SQL}`,
  );
  expect(replayed([old, replacement, third])).toStrictEqual([third.version]);
});

it.each([
  ['an id no supplied migration has', '20261201000000'],
  ['a migration that is not an API-role check', '20261213000000'],
  ['a later check', '20261215000000'],
  ['itself', '20261214500000'],
])('refuses a check that names %s, and applies nothing', (_, id) => {
  const later = syntheticMigration('20261215000000_api_roles_later_check', CHECK_SQL);
  const bad = syntheticMigration(
    '20261214500000_api_roles_bad_check',
    `-- supersedes: ${id}\n${CHECK_SQL}`,
  );
  expect(() => reachChecks([old, plain, bad, later], new Map())).toThrow(
    /20261214500000_api_roles_bad_check supersedes .*Nothing was applied/u,
  );
});

it('reads the header only in the leading comments, not in the body', () => {
  const body = syntheticMigration(
    '20261214000000_api_roles_body_check',
    `-- A check.\ndo $$ begin\n-- supersedes: 20261211144531\nnull; end $$;`,
  );
  expect(replayed([old, body])).toStrictEqual([old.version, body.version]);
});

it('ignores the header on a migration that is not a check', () => {
  const notCheck = syntheticMigration(
    '20261214000000_grants',
    `-- supersedes: 20261211144531\nselect 1;`,
  );
  expect(replayed([old, notCheck])).toStrictEqual([old.version]);
});

it('every shipped supersedes line sits on an API-role check and names an earlier one', () => {
  const onDisk = readMigrations('migrations');
  expect(() => reachChecks(onDisk, new Map())).not.toThrow();
  const elsewhere = onDisk.filter(
    (m) =>
      !/_api_roles_.*check$/u.test(m.version) &&
      m.statements.some((statement) => /^--\s*supersedes:/mu.test(statement)),
  );
  expect(elsewhere.map((m) => m.version)).toStrictEqual([]);
});
