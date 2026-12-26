// SPDX-License-Identifier: AGPL-3.0-only
//
// An older commit's files with the packages its own lockfile names, for the
// upgrade drill's seed. Today's packages would not do: a package upgrade can
// take away what the older code calls (parse5 8.1 did, #3739).
//
// `installLocked` never reaches the network unless its caller says so, and the
// drill never does: `upgrade-drill-fetch.mjs` puts the packages on the machine
// before a drill, and a drill that misses one stops and names that command.
//
// pnpm wants two things on the machine, each kept in its own place. The packages
// are in its store. The registry's record of each package is in its cache, or
// the pass it noted there for the same lockfile: before any install, offline
// too, pnpm holds the lockfile against the older pnpm-workspace.yaml's rules on
// a version's age and trust. Without the record it stops with
// ERR_PNPM_META_FETCH_FAIL, even where every package is in the store; without a
// package, with ERR_PNPM_NO_OFFLINE_TARBALL. The rules stay on, and the fetch
// brings both. A new pnpm can start an empty cache, as 12.10 did after 12.3.

import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));

/** Corepack downloads nothing, and pnpm does not wait 70 seconds to retry what it may not fetch. */
const OFFLINE = { COREPACK_ENABLE_NETWORK: '0', pnpm_config_fetch_retries: '0' };

const manifestIn = (folder: string) => {
  const path = join(folder, 'package.json');
  return { path, manifest: JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown> };
};

const lockDocuments = (path: string) =>
  readFileSync(path, 'utf8')
    .split(/^---\n/mu)
    .filter((one) => one.trim() !== '');
const aboutPnpm = (document: string) => document.includes('\n    packageManagerDependencies:');

/**
 * Names this checkout's pnpm in `tree`, a temporary copy, where it names another.
 * pnpm and Corepack both switch to the version a folder names, and an older one
 * would be a download. The lockfile's own document about pnpm follows, since a
 * frozen install wants the two to agree; the document that names the packages
 * and their hashes is left as it is.
 */
function useThisPnpm(tree: string): void {
  const { path, manifest } = manifestIn(tree);
  const packageManager = manifestIn(root).manifest['packageManager'];
  if (manifest['packageManager'] === packageManager) return;
  writeFileSync(path, JSON.stringify({ ...manifest, packageManager }));
  const lockfile = join(tree, 'pnpm-lock.yaml');
  const ours = lockDocuments(join(root, 'pnpm-lock.yaml')).find((one) => aboutPnpm(one));
  const packages = lockDocuments(lockfile).filter((one) => !aboutPnpm(one));
  writeFileSync(lockfile, `---\n${[ours, ...packages].join('---\n')}`);
}

/**
 * Installs what `tree`'s root package names, exactly as its lockfile has it:
 * its list of packages is not changed, each one is checked against its hash there,
 * and no package's install script runs. Answers null, or pnpm's error code.
 */
export function installLocked(
  tree: string,
  { network = false }: { readonly network?: boolean } = {},
): string | null {
  useThisPnpm(tree);
  const run = spawnSync(
    'pnpm',
    [
      'install',
      '--frozen-lockfile',
      '--ignore-scripts',
      // The packages folder resolves from the root, so the root's are all it needs:
      // the development ones too, since `postgres` is among them.
      '--filter',
      '.',
      ...(network ? ['--registry', 'https://registry.npmjs.org/'] : ['--offline']),
    ],
    {
      cwd: tree,
      encoding: 'utf8',
      env: { ...process.env, ...(network ? {} : OFFLINE) },
    },
  );
  if (run.status === 0) return null;
  const output = `${run.stdout ?? ''}${run.stderr ?? ''}`;
  return (
    /ERR_PNPM_[A-Z_]+/u.exec(output)?.[0] ??
    (run.error as NodeJS.ErrnoException | undefined)?.code ??
    `pnpm exit ${String(run.status)}`
  );
}

/** Runs `use` over `commit`'s files in a temporary folder, removed afterwards. */
export async function withFilesAt<T>(
  commit: string,
  use: (tree: string) => T | Promise<T>,
): Promise<T> {
  const directory = mkdtempSync(join(tmpdir(), 'upgrade-drill-base-'));
  try {
    const archive = execFileSync('git', ['archive', commit], { cwd: root, maxBuffer: 1 << 30 });
    execFileSync('tar', ['-x', '-C', directory], { input: archive });
    return await use(directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
