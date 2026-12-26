// SPDX-License-Identifier: AGPL-3.0-only
//
// `node scripts/local/upgrade-drill-fetch.mjs [--commit <id>]...`
//
// Puts on this machine the packages an upgrade drill's older commits are locked
// to, so the drill itself needs no network (upgrade-drill-packages.ts). They
// come from the public registry into pnpm's store, and the registry's records of
// them into its cache; neither this checkout's packages nor its lockfile changes.
// With no --commit it
// fetches for the versions the suites start from.

import { parseArgs } from 'node:util';
import { installLocked, withFilesAt } from './upgrade-drill-packages.ts';
import { baseCommit } from './upgrade-drill-seed.mjs';

/** Where the suites start a drill: upgrade-drill*.test.ts, then the two run-side ones. */
const SUITES_START_AT = [
  '0023_delegation_revocation_cause',
  '0041_gate_escalation',
  '20261007110600_budget_answer_hold_state',
];

const { values } = parseArgs({ options: { commit: { type: 'string', multiple: true } } });
const found =
  values.commit === undefined
    ? SUITES_START_AT.map((version) => baseCommit(version))
    : values.commit.map((commit) =>
        /^[0-9a-f]{7,64}$/u.test(commit)
          ? { commit }
          : { refused: `--commit must be a commit id, not ${commit}` },
      );

for (const { commit, refused } of found) {
  const failed =
    refused ??
    // oxlint-disable-next-line no-await-in-loop -- one store, one install at a time
    (await withFilesAt(commit, (tree) => installLocked(tree, { network: true })));
  if (failed === null) console.log(`upgrade-drill: ${commit.slice(0, 10)}'s packages are here`);
  else {
    console.error(`upgrade-drill: could not fetch ${commit?.slice(0, 10) ?? ''}: ${failed}`);
    process.exitCode = 1;
  }
}
