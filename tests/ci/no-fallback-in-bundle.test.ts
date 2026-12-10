// SPDX-License-Identifier: AGPL-3.0-only
//
// T4b2's invariant, `no_fallback_in_bundle` (split section 3.2, T4-R3): a
// search of the built web bundle for the strings that would select a fixture
// path finds nothing, and planting one makes the search fail. The bundle is
// the production web build; the search reads every file in it and
// the module graph Rollup recorded, so a fixture module that reached the
// bundle is caught by its path even when minifying renamed its exports.
//
// It builds the bundle unless `pnpm check` built it in this run and says so
// (CHECK_WEB_BUILD, tests/ci/web-bundle-build.ts). Under the check other tests
// copy the bundle in workers beside this one, and rebuilding would empty the
// directory under them. Otherwise it builds into its own temporary folder.

import { spawnSync } from 'node:child_process';
import {
  appendFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { STAMP_FILE } from '../../apps/web/build-stamp.ts';
import { fixtureSelectors, scanBundle } from './fixture-bundle.ts';
import { BUILT_VARIABLE, missingFromBundle, needsBuild } from './web-bundle-build.ts';

const ROOT = resolve(import.meta.dirname, '../..');
const scratch = mkdtempSync(join(tmpdir(), 'no-fallback-'));
const shared = join(ROOT, 'apps/web/dist');
const checked = !needsBuild(shared, process.env[BUILT_VARIABLE]);
const DIST = checked ? shared : join(scratch, 'dist');

/** A copy of the built bundle to plant in; the real one is never edited. */
function copyOfBundle(name: string): string {
  const copy = join(scratch, name);
  cpSync(DIST, copy, { recursive: true });
  return copy;
}

afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

describe('no_fallback_in_bundle', () => {
  beforeAll(() => {
    if (checked) return;
    const built = spawnSync(
      'corepack',
      ['pnpm', '--filter', '@launchastro/web', 'run', 'build', '--outDir', DIST, '--emptyOutDir'],
      { cwd: ROOT, encoding: 'utf8', timeout: 180_000 },
    );
    expect(built.status, `${built.stdout}${built.stderr}`).toBe(0);
  }, 180_000);

  it('the shipped bundle carries no fixture selector and no module from tests/', () => {
    expect(missingFromBundle(DIST)).toStrictEqual([]);
    expect(scanBundle(DIST)).toStrictEqual([]);
  });

  it('a fixture selector planted in the built script fails, naming the file and the selector', () => {
    const copy = copyOfBundle('planted-string');
    const script = readdirSync(join(copy, 'assets')).find((file) => file.endsWith('.js')) as string;
    appendFileSync(
      join(copy, 'assets', script),
      '\nconsole.log(new URLSearchParams(location.search).get("fixture"));\n',
    );
    expect(scanBundle(copy)).toStrictEqual([{ file: `assets/${script}`, selector: 'fixture' }]);
  });

  it('a fixture module recorded in the module graph fails even with its strings minified away', () => {
    const copy = copyOfBundle('planted-module');
    const graph = JSON.parse(readFileSync(join(copy, 'module-graph.json'), 'utf8')) as {
      modules: Record<string, string[]>;
    };
    graph.modules['apps/web/src/main.tsx']?.push('tests/support/declining-reporter.ts');
    graph.modules['tests/support/declining-reporter.ts'] = [];
    writeFileSync(
      join(copy, 'module-graph.json'),
      JSON.stringify(graph).replaceAll('fixture', 'f'),
    );
    const hits = scanBundle(copy).map((hit) => hit.selector);
    expect(hits).toContain('tests/support/declining-reporter.ts');
  });

  it('the search is not blind: it finds the selectors in the test-only fixture sources themselves', () => {
    const copy = join(scratch, 'sources');
    cpSync(join(ROOT, 'tests/support/declining-reporter.ts'), join(copy, 'declining-reporter.ts'));
    cpSync(join(ROOT, 'tests/fixture/snapshot/snapshot.ts'), join(copy, 'snapshot.ts'));
    expect(scanBundle(copy).length).toBeGreaterThan(0);
  });
});

describe('no_fallback_in_bundle: the selectors', () => {
  /** A repository with one test-only module and, optionally, a shipped one of the same stem. */
  function repository(name: string, shipped: readonly string[]): string {
    const root = join(scratch, name);
    for (const file of [
      'tests/fixture/snapshot.ts',
      'tests/support/sign-in.ts',
      'tests/support/declining-reporter.ts',
      ...shipped,
    ]) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), '');
    }
    return root;
  }

  it('a test-only stem that a shipped module also has is no selector; its path still is', () => {
    const selectors = fixtureSelectors(
      repository('shared-stem', ['apps/web/src/session/sign-in.ts']),
    );
    expect(selectors).not.toContain('sign-in');
    expect(selectors).toContain('tests/support/sign-in.ts');
    expect(selectors).toContain('declining-reporter');
    expect(selectors).toContain('fixture');
  });

  it('a stem only a module under node_modules or a build output has stays a selector', () => {
    const selectors = fixtureSelectors(
      repository('outside-source', [
        'apps/web/node_modules/pkg/sign-in.js',
        'apps/web/dist/assets/sign-in.js',
      ]),
    );
    expect(selectors).toContain('sign-in');
  });
});

describe('no_fallback_in_bundle: building the bundle unless this check just built it', () => {
  /** The build `pnpm check` names in CHECK_WEB_BUILD, the stamp its build step wrote. */
  const BUILT = '0123456789ab';

  /** A bundle directory stamped with `build`, or with no stamp file when it is undefined. */
  function bundle(name: string, build?: string): string {
    const dist = join(scratch, name);
    mkdirSync(dist, { recursive: true });
    if (build !== undefined) writeFileSync(join(dist, STAMP_FILE), JSON.stringify({ build }));
    return dist;
  }

  it('builds when there is no bundle', () => {
    expect(needsBuild(join(scratch, 'never-built'), BUILT)).toBe(true);
  });

  it('builds when the bundle carries no stamp', () => {
    expect(needsBuild(bundle('unstamped'), BUILT)).toBe(true);
  });

  it('builds when the bundle is stamped with another build than the check made', () => {
    expect(needsBuild(bundle('other-commit', 'ba9876543210'), BUILT)).toBe(true);
  });

  it('builds outside a check, even over a copy holding only a stamp that names the clean commit', () => {
    expect(needsBuild(bundle('outside-a-check', BUILT))).toBe(true);
  });

  it('builds when the check names an empty build', () => {
    expect(needsBuild(bundle('empty-name', BUILT), '')).toBe(true);
  });

  it('keeps the bundle the check built in this run, so nothing rewrites it under other tests', () => {
    expect(needsBuild(bundle('this-run', BUILT), BUILT)).toBe(false);
  });

  it('keeps the bundle of a changed tree too, when the check built that tree in this run', () => {
    expect(needsBuild(bundle('this-run-changed', `${BUILT}-dirty`), `${BUILT}-dirty`)).toBe(false);
  });
});

describe('no_fallback_in_bundle: a bundle worth scanning', () => {
  it('a copy holding only the stamp file lacks the module graph and every script', () => {
    const dist = join(scratch, 'stamp-only');
    mkdirSync(dist, { recursive: true });
    writeFileSync(join(dist, STAMP_FILE), JSON.stringify({ build: '0123456789ab' }));
    expect(missingFromBundle(dist)).toStrictEqual(['module-graph.json', 'a .js file in assets/']);
  });

  it('a script outside assets/ does not count as the bundle script', () => {
    const dist = join(scratch, 'script-elsewhere');
    mkdirSync(dist, { recursive: true });
    writeFileSync(join(dist, 'module-graph.json'), '{"modules":{}}');
    writeFileSync(join(dist, 'theme-before-paint.js'), '');
    expect(missingFromBundle(dist)).toStrictEqual(['a .js file in assets/']);
  });

  it('a bundle with its module graph and a script in assets/ lacks nothing', () => {
    const dist = join(scratch, 'whole');
    mkdirSync(join(dist, 'assets'), { recursive: true });
    writeFileSync(join(dist, 'module-graph.json'), '{"modules":{}}');
    writeFileSync(join(dist, 'assets', 'index-0a1b2c.js'), '');
    expect(missingFromBundle(dist)).toStrictEqual([]);
  });
});
