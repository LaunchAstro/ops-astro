// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import {
  A,
  git,
  B,
  PER_SUITE,
  head,
  kept,
  repoWith,
  fileOf,
  suite,
  type Files,
} from './named-suites-kept-fixture.ts';

const PROVIDERS = 'tests/api/c40-provider-suites.json';
const RUNNER = 'tests/api/c40-password-set-provider-containers.mjs';
const PROVIDER_SOURCE = `
import { readProviderSuites } from '../../scripts/provider-suites.ts';
try {
  const result = spawnSync('corepack', [
    'pnpm', 'exec', 'vitest', 'run', '--maxWorkers=2', ...readProviderSuites(process.cwd()),
  ]);
} finally {}
`;
const PROVIDER_FILES: Files = {
  [PROVIDERS]: { suites: [A] },
  [RUNNER]: PROVIDER_SOURCE,
};

describe('explicit provider coverage retains database suites', () => {
  it('passes a named and isolation suite moved to the provider runner', () => {
    const { repo, base } = repoWith(PER_SUITE);
    head(repo, { [fileOf(A)]: null, ...PROVIDER_FILES });
    const run = kept(repo, base);
    expect(run.status, run.out).toBe(0);
    expect(run.out).toContain('named 2 -> 1, isolation 1 -> 0');
  });

  it('passes an isolation suite retained by the provider runner while still named', () => {
    const { repo, base } = repoWith(PER_SUITE);
    head(repo, { [fileOf(A)]: suite('invariant', false), ...PROVIDER_FILES });
    const run = kept(repo, base);
    expect(run.status, run.out).toBe(0);
  });

  it('refuses a removal when the provider runner covers only another suite', () => {
    const { repo, base } = repoWith(PER_SUITE);
    head(repo, { [fileOf(A)]: null, ...PROVIDER_FILES, [PROVIDERS]: { suites: [B] } });
    const run = kept(repo, base);
    expect(run.status, run.out).toBe(1);
    expect(run.out).toContain(`no longer named: ${A}`);
    expect(run.out).toContain(`no longer marked isolation: ${A}`);
  });

  it('refuses a provider inventory whose runner is missing', () => {
    const { repo, base } = repoWith(PER_SUITE);
    head(repo, { [fileOf(A)]: null, [PROVIDERS]: { suites: [A] } });
    const run = kept(repo, base);
    expect(run.status, run.out).toBe(1);
    expect(run.out).toContain(RUNNER);
  });

  it.each([
    ['only mentions the call in a comment', `// ${PROVIDER_SOURCE.replaceAll('\n', '\n// ')}`],
    [
      'runs a different list',
      PROVIDER_SOURCE.replace('...readProviderSuites(process.cwd())', `'${B}'`),
    ],
    ['runs without the worker limit', PROVIDER_SOURCE.replace("'--maxWorkers=2', ", '')],
    ['imports a different reader', PROVIDER_SOURCE.replace('provider-suites.ts', 'unrelated.ts')],
  ])('refuses replacement coverage when the runner %s', (_, source) => {
    const { repo, base } = repoWith(PER_SUITE);
    head(repo, { [fileOf(A)]: null, ...PROVIDER_FILES, [RUNNER]: source });
    const run = kept(repo, base);
    expect(run.status, run.out).toBe(1);
    expect(run.out).toContain(RUNNER);
  });
});

describe('renamed provider coverage', () => {
  it.each([true, false])('requires coverage at the renamed path: covered=%s', (covered) => {
    const moved = 'tests/api/moved.test.ts';
    const { repo, base } = repoWith(PER_SUITE);
    git(repo, 'mv', A, moved);
    head(repo, {
      [fileOf(A)]: null,
      ...PROVIDER_FILES,
      [PROVIDERS]: { suites: [covered ? moved : A] },
    });
    const run = kept(repo, base);
    expect(run.status, run.out).toBe(covered ? 0 : 1);
    if (!covered) expect(run.out).toContain(`${A} -> ${moved}`);
  });
});

describe('provider coverage is retained after a transfer', () => {
  it.each([null, { suites: [B] }])('refuses later loss of provider coverage: %j', (inventory) => {
    const { repo, base } = repoWith({ ...PER_SUITE, [fileOf(A)]: null, ...PROVIDER_FILES });
    head(repo, { [PROVIDERS]: inventory });
    const run = kept(repo, base);
    expect(run.status, run.out).toBe(1);
    expect(run.out).toContain(`no longer covered by provider runner: ${A}`);
  });

  it('allows provider coverage to end when its test file is deleted', () => {
    const { repo, base } = repoWith({ ...PER_SUITE, [fileOf(A)]: null, ...PROVIDER_FILES });
    head(repo, { [A]: null, [PROVIDERS]: { suites: [B] } });
    const run = kept(repo, base);
    expect(run.status, run.out).toBe(0);
  });
});
