// SPDX-License-Identifier: AGPL-3.0-only
import { spawnSync } from 'node:child_process';
import { expect, it } from 'vitest';

const RESET = new URL('../../scripts/ops/staging-reset.mjs', import.meta.url).pathname;

it('refuses an invalid reset setting without loading the operator gate', () => {
  // Loading the gate pulls in the core package for every CLI invocation, even
  // though the reset only needs the deployment record's filename. Refuse that
  // import here so this proof does not depend on the machine's current load.
  const loader = `
    import { registerHooks } from 'node:module';
    registerHooks({
      resolve(specifier, context, nextResolve) {
        const resolved = nextResolve(specifier, context);
        if (resolved.url.endsWith('/scripts/ops/operator.ts'))
          throw new Error('the reset loaded the operator gate');
        return resolved;
      },
    });
  `;
  const result = spawnSync(
    process.execPath,
    ['--import', `data:text/javascript,${encodeURIComponent(loader)}`, RESET],
    {
      env: { PATH: process.env['PATH'] ?? '', STAGING_PROJECT_REF: 'invalid' },
      encoding: 'utf8',
      timeout: 10_000,
    },
  );
  expect(result.error).toBeUndefined();
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('STAGING_PROJECT_REF is not a project reference');
  expect(result.stderr).toContain('Nothing was done');
  expect(result.stderr).not.toContain('the reset loaded the operator gate');
});
