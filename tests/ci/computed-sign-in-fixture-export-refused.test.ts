// SPDX-License-Identifier: AGPL-3.0-only
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { expect, it } from 'vitest';
import { unpackHead } from '../support/head-archive.ts';

it('a computed unmarked issuer exported by a fixture makes the guard red', () => {
  // A file planted in this checkout would turn the guard red in a run beside this one.
  const copy = unpackHead(join(import.meta.dirname, '../..'), 'marker-guard-');
  const fixture = join(copy, 'tests/fixture', `marker-guard-${randomUUID()}.fixture.ts`);
  try {
    writeFileSync(
      fixture,
      "// SPDX-License-Identifier: AGPL-3.0-only\nconst unmarked = () => 'synthetic-unmarked-issuer';\nexport const ISSUER = unmarked();\n",
    );
    const run = spawnSync(
      process.execPath,
      ['node_modules/vitest/vitest.mjs', 'run', 'tests/ci/test-only-fixture-values.test.ts', '--no-file-parallelism'],
      { cwd: copy, encoding: 'utf8', timeout: 20_000 },
    );
    expect(run.status).not.toBe(0);
    // Red for this export, by the guard's own case, not for any other reason.
    // Colour codes sit between the glyph and the title on a coloured run.
    const out = stripVTControlCharacters(`${run.stdout}${run.stderr}`);
    expect(out).toContain('× no fixture or support module exports an unmarked sign-in value');
    const named = `fixture/${basename(fixture)}: ISSUER`;
    expect(out).toContain(`"${named}"`);
    process.stderr.write(`${basename(import.meta.filename)}: the guard refused ${named}\n`);
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
}, 30_000);
