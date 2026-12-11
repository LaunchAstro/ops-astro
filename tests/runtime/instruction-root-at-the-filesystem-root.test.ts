// SPDX-License-Identifier: AGPL-3.0-only
// A filesystem root is a configuration fault in every spelling.
import { mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, it } from 'vitest';
import { captureManifest, storeUnavailable } from '../../packages/core-runtime/src/definitions.ts';
import { directorySource } from '../../packages/core-runtime/src/instruction-root.ts';

const folder = realpathSync(mkdtempSync(join(tmpdir(), 'instruction-at-root-')));
const alias = join(folder, 'root-alias');
symlinkSync('/', alias);
writeFileSync(join(folder, 'entry.md'), 'beneath the intended root');
const ownedPath = `${folder.slice(1)}/entry.md`;
// Walk up from the real temporary directory, without relying on /tmp being a plain directory.
const parents = `${folder}${'/..'.repeat(folder.split('/').filter(Boolean).length)}`;
afterAll(() => rmSync(folder, { recursive: true, force: true }));

it.each(['/', '//', '/.', '/./', alias, `${alias}/`, parents])(
  'refuses root spelling %s as an unavailable store before it can capture bytes',
  async (root) => {
    expect(await realpath(root)).toBe('/');
    const source = directorySource(root);
    expect(await source.available?.()).toBe(false);
    expect(await source.read(ownedPath)).toBeUndefined();
    expect(await captureManifest(source, [ownedPath])).toEqual(storeUnavailable());
  },
);

it('keeps an ordinary root with a trailing slash readable', async () => {
  const source = directorySource(`${folder}/`);
  expect(await source.available?.()).toBe(true);
  expect(new TextDecoder().decode(await source.read('entry.md'))).toBe('beneath the intended root');
});
