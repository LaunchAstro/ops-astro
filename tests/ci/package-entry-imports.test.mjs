// SPDX-License-Identifier: AGPL-3.0-only

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';

const root = resolve(import.meta.dirname, '../..');
const read = (path) => readFileSync(resolve(root, path), 'utf8');

test('production imports enter each package through its index', () => {
  for (const path of [
    'apps/cli/client.ts',
    'apps/cli/main.ts',
    'apps/web/src/operations/client.ts',
    'apps/web/src/records/submit.ts',
  ]) {
    assert.equal(
      /from\s*['"][^'"]*packages\/core-commands\/src\/(?!index\.ts)[^'"]+['"]/u.test(read(path)),
      false,
      `${path} reaches past the command package index`,
    );
  }
});

test('CSS imports also enter packages through their index', () => {
  const fixture = mkdtempSync(join(tmpdir(), 'sol-cq4-css-'));
  try {
    for (const path of ['apps/web/src', 'packages/ui/src']) {
      mkdirSync(join(fixture, path), { recursive: true });
    }
    writeFileSync(join(fixture, '.dependency-cruiser.cjs'), read('.dependency-cruiser.cjs'));
    writeFileSync(
      join(fixture, 'apps/web/src/main.tsx'),
      "import '../../../packages/ui/src/styles.css';\nexport const app = 1;\n",
    );
    writeFileSync(join(fixture, 'packages/ui/src/styles.css'), 'body { color: black; }\n');
    writeFileSync(join(fixture, 'packages/ui/src/index.ts'), 'export const ui = 1;\n');
    const run = spawnSync(
      process.execPath,
      [join(root, 'scripts/deps-cruise.mjs'), 'apps', 'packages'],
      {
        encoding: 'utf8',
        env: { ...process.env, DEPS_CRUISE_ROOT: fixture },
      },
    );
    assert.equal(
      run.status === 1 && /index-only/u.test(run.stderr),
      true,
      `deps:cruise did not reject the CSS import by index-only (status ${String(run.status)}; ${run.stderr.trim()})`,
    );
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
  assert.equal(
    /import\s*['"][^'"]*packages\/ui\/src\/styles\/[^'"]+\.css['"]/u.test(
      read('apps/web/src/main.tsx'),
    ),
    false,
    'the web imports UI CSS directly from another package src/ path',
  );
});
