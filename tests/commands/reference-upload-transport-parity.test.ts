// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
// @ts-expect-error -- a plain script with no declaration file
import { run } from '../../scripts/command-parity.mjs';

const root = join(import.meta.dirname, '../..');

it.each([
  'screens/brand-voice/references/UploadPanel.tsx',
  'screens/brand-voice/references/upload.ts',
])('the signed upload transport in %s does not exempt another direct request', (file) => {
  const original = readFileSync(join(root, 'apps/web/src', file), 'utf8');
  expect(run(new Map([[file, original]])).failures).toEqual([]);
  const planted = `${original}\nvoid fetch('/api/b/example/task/delete');\n`;
  expect(run(new Map([[file, planted]])).failures).toContain(
    `${file} sends a request itself, with no command or CLI verb`,
  );
});
