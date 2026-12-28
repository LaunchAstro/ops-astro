// SPDX-License-Identifier: AGPL-3.0-only
//
// An older checkout in the upgrade drill runs on the packages its own lockfile
// names, never on today's (#3739). A package upgrade had taken away what the
// older code called, and the drill stopped before it wrote a row.
//
// No case here needs a database or the network. The two run-side upgrade
// suites run a real older version through the whole drill.

import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import { installLocked } from '../../scripts/local/upgrade-drill-packages.ts';
// @ts-expect-error -- a plain script, with no types of its own
import { seed } from '../../scripts/local/upgrade-drill-seed.mjs';

let folder: string;

/** A folder with a store and a cache of its own, which every pnpm started from here uses. */
function ownFolder(): string {
  const own = mkdtempSync(join(tmpdir(), 'drill-packages-'));
  vi.stubEnv('pnpm_config_store_dir', join(own, 'store'));
  vi.stubEnv('pnpm_config_cache_dir', join(own, 'cache'));
  return own;
}

beforeEach(() => {
  // Nothing in the store or the cache: what the machine's hold would decide
  // which of the two pnpm misses first.
  folder = ownFolder();
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(folder, { recursive: true, force: true });
});

function pnpm(cwd: string, ...args: string[]): void {
  // A folder that pins a pnpm makes pnpm ask the registry about that version, and with a cache as
  // empty as a case's own it asks every time: 1 to 8 seconds. The one in hand is the one pinned.
  const env = { ...process.env, pnpm_config_pm_on_fail: 'ignore' };
  const run = spawnSync('pnpm', args, { cwd, env, encoding: 'utf8' });
  expect(run.status, run.stdout + run.stderr).toBe(0);
}

/** The pnpm this repository pins, so no fixture makes Corepack fetch another. */
const { packageManager } = JSON.parse(readFileSync('package.json', 'utf8')) as {
  packageManager: string;
};

const json = (path: string, value: unknown) => writeFileSync(path, JSON.stringify(value));

/** A `parse5` 0.0.1 of our own, packed, whose install script would leave a file. */
function packOlder(within: string, body: string): void {
  const source = join(within, 'source');
  mkdirSync(source, { recursive: true });
  json(join(source, 'package.json'), {
    name: 'parse5',
    version: '0.0.1',
    packageManager,
    scripts: { postinstall: "node -e \"fs.writeFileSync('ran', '')\"" },
  });
  writeFileSync(join(source, 'index.js'), body);
  pnpm(source, 'pack', '--pack-destination', join(within, 'tree'));
}

const touched = () => {
  throw new Error('the seed reached the database');
};

/** An older checkout, locked to that package and naming an older pnpm. */
function makeOlderTree(within: string): void {
  const tree = join(within, 'tree');
  mkdirSync(tree);
  packOlder(within, 'export const older = true;');
  const manifest = {
    name: 'older',
    private: true,
    dependencies: { parse5: 'file:./parse5-0.0.1.tgz' },
  };
  json(join(tree, 'package.json'), { ...manifest, packageManager });
  writeFileSync(join(tree, 'pnpm-workspace.yaml'), 'packages: []\n');
  pnpm(tree, 'install', '--lockfile-only', '--offline');
  json(join(tree, 'package.json'), { ...manifest, packageManager: 'pnpm@11.0.0' });
}

describe('the older checkout’s packages', () => {
  // Packing and locking start pnpm twice. That is the same for each case, so it
  // is done once, outside a case's five seconds, and each case gets a copy.
  let made: string;
  beforeAll(() => {
    made = ownFolder();
    makeOlderTree(made);
    vi.unstubAllEnvs();
  });
  afterAll(() => {
    rmSync(made, { recursive: true, force: true });
  });
  const olderTree = () => {
    cpSync(join(made, 'tree'), join(folder, 'tree'), { recursive: true });
    return join(folder, 'tree');
  };

  it('are the ones its own lockfile names, with no install script run', () => {
    const tree = olderTree();
    const lockedPackages = () =>
      readFileSync(join(tree, 'pnpm-lock.yaml'), 'utf8')
        .split(/^---\n/mu)
        .at(-1);
    const locked = lockedPackages();
    expect(locked).toContain('parse5@file:parse5-0.0.1.tgz');
    expect(installLocked(tree)).toBeNull();
    // By the pnpm in hand: the older one it named would have been a download.
    expect(JSON.parse(readFileSync(join(tree, 'package.json'), 'utf8'))).toMatchObject({
      packageManager,
    });
    const installed = join(tree, 'node_modules/parse5');
    expect(JSON.parse(readFileSync(join(installed, 'package.json'), 'utf8'))).toMatchObject({
      version: '0.0.1',
    });
    expect(existsSync(join(installed, 'ran'))).toBe(false);
    expect(lockedPackages()).toBe(locked);
  });

  it('are refused when a package is not the one the lockfile’s hash names', () => {
    const tree = olderTree();
    packOlder(folder, 'export const older = "changed";');
    expect(installLocked(tree)).toMatch(/INTEGRITY/u);
  });
});

const AGE_AND_TRUST_OFF = {
  pnpm_config_minimum_release_age: '0',
  pnpm_config_trust_policy: 'off',
};

describe('the seed', () => {
  // Unpacks this whole repository: 6 s on a busy M5, over the 5 s default.
  it.each([
    // pnpm holds the lockfile against the age and trust rules first, and that
    // takes the registry's record of each package.
    { missing: 'the registry’s records', code: 'ERR_PNPM_META_FETCH_FAIL', rules: {} },
    // With those rules out of the way it gets as far as the packages.
    { missing: 'a package', code: 'ERR_PNPM_NO_OFFLINE_TARBALL', rules: AGE_AND_TRUST_OFF },
  ])(
    'stops without $missing, naming the command that fetches them, before any row',
    async ({ code, rules }) => {
      for (const [name, value] of Object.entries(rules)) vi.stubEnv(name, value);
      const head = spawnSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
      await expect(seed({ withBusiness: touched }, head)).rejects.toThrow(
        `(${code}); fetch them first: ` +
          `node scripts/local/upgrade-drill-fetch.mjs --commit ${head}`,
      );
    },
    60_000,
  );
});

interface Job {
  readonly steps: readonly { readonly run?: string }[];
}

describe('CI fetches them before a drill needs them', () => {
  const { jobs } = parse(readFileSync('.github/workflows/ci.yml', 'utf8')) as {
    jobs: Record<string, Job>;
  };
  const jobRunning = (command: string) =>
    Object.values(jobs)
      .map((job) => job.steps.map((step) => step.run ?? ''))
      .find((runs) => runs.some((run) => run.includes(command))) ?? [];

  it.each([
    ['local checks', 'container-suites.json'],
    ['database conformance', 'pnpm run db:conformance'],
  ])('in %s', (check, suites) => {
    const runs = jobRunning(suites);
    const fetched = runs.indexOf(
      `node scripts/ci-scope.ts '${check}' -- node scripts/local/upgrade-drill-fetch.mjs`,
    );
    expect(fetched).toBeGreaterThan(runs.indexOf('pnpm install --frozen-lockfile'));
    expect(fetched).toBeLessThan(runs.findIndex((run) => run.includes(suites)));
  });

  it('in the nightly look-ahead', () => {
    const { jobs: nightly } = parse(readFileSync('.github/workflows/lookahead.yml', 'utf8')) as {
      jobs: Record<string, Job>;
    };
    const runs = Object.values(nightly).flatMap((job) => job.steps.map((step) => step.run ?? ''));
    const fetched = runs.indexOf('node scripts/local/upgrade-drill-fetch.mjs');
    expect(fetched).toBeGreaterThan(runs.indexOf('pnpm install --frozen-lockfile'));
    expect(fetched).toBeLessThan(runs.findIndex((run) => run.includes('pnpm run db:conformance')));
  });

  it('for the base commit, on a pull request that adds a migration', () => {
    const run = jobRunning('verify:upgrade-drill').find((one) =>
      one.includes('verify:upgrade-drill'),
    );
    expect(run).toMatch(
      /upgrade-drill-fetch\.mjs --commit "\$BASE_SHA"\n\s*pnpm run verify:upgrade-drill/u,
    );
  });
});
