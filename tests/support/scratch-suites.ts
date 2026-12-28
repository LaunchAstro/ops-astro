// SPDX-License-Identifier: AGPL-3.0-only
//
// A folder for the suites a test writes and runs for itself.
//
// Other tests copy or list whole source trees (tests/support/source-mutant.ts
// copies `tests`, `packages`, `apps`, `scripts` and `migrations`). A folder that
// goes while Node's `cpSync` walks past it ends the whole process, with no error
// a test could catch (#4092). So the folder lies under the ignored `.local/`,
// which nothing copies, and still inside the repository, so a bare import such as
// `pg` resolves. It is as deep as a folder in `tests/<area>/`, so relative
// imports read the same.
//
// vitest.config.ts collects nothing from there unless the run names the folder,
// which `scratchSuitesEnv` does. No other run in the checkout sees it.

import { mkdirSync, mkdtempSync } from 'node:fs';
import { join, relative } from 'node:path';

/** A new folder for `name`'s suites in the repository at `root`. The caller removes it. */
export function makeScratchSuites(root: string, name: string): string {
  const home = join(root, '.local', 'scratch-suites');
  mkdirSync(home, { recursive: true });
  return mkdtempSync(join(home, `${name}-`));
}

/** The variable that has a vitest run over `root` collect the suites in `folder` too. */
export function scratchSuitesEnv(root: string, folder: string): { SCRATCH_SUITES: string } {
  return { SCRATCH_SUITES: relative(root, folder) };
}
