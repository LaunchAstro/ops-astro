// SPDX-License-Identifier: AGPL-3.0-only
//
// #460: the instruction root walks every segment without following links, then
// opens the file with O_NOFOLLOW, which guards only the last segment. A
// directory on the way swapped for a link between the walk and the open must
// not let the read return a file outside the root, whether the link stays or
// the directory is put back straight after the open. On Linux the kernel names
// the opened file (`/proc/self/fd`), and a file opened outside is refused even
// when the path, put back, names that very file through a hard link.

import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { directorySource } from '../../packages/core-runtime/src/index.ts';

/** What the next open of the skill file does around the real open; unset, it only opens. */
const race = vi.hoisted(() => ({
  around: undefined as undefined | ((opening: () => Promise<FileHandle>) => Promise<FileHandle>),
}));

vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>();
  const open = async (...args: Parameters<typeof real.open>): Promise<FileHandle> => {
    const around = race.around;
    if (around === undefined || !String(args[0]).endsWith(join('skills', 'brief', 'SKILL.md')))
      return await real.open(...args);
    race.around = undefined;
    return await around(async () => await real.open(...args));
  };
  return { ...real, open, default: { ...real, open } };
});

let root: string;
let outside: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'i460-root-'));
  outside = mkdtempSync(join(tmpdir(), 'i460-outside-'));
  mkdirSync(join(root, 'skills', 'brief'), { recursive: true });
  writeFileSync(join(root, 'skills', 'brief', 'SKILL.md'), '# Brief\n');
  writeFileSync(join(outside, 'SKILL.md'), 'outside the root\n');
});

afterEach(() => {
  race.around = undefined;
  rmSync(root, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});

const text = (bytes: Uint8Array | undefined): string | undefined =>
  bytes === undefined ? undefined : new TextDecoder().decode(bytes);

/** Swap `skills/brief` for a link to the outside directory. */
function swap(): void {
  renameSync(join(root, 'skills', 'brief'), join(root, 'skills', 'brief-away'));
  symlinkSync(outside, join(root, 'skills', 'brief'));
}

/** Put the real `skills/brief` back. */
function restore(): void {
  unlinkSync(join(root, 'skills', 'brief'));
  renameSync(join(root, 'skills', 'brief-away'), join(root, 'skills', 'brief'));
}

describe('the instruction root under a directory swap', () => {
  it('reads the file inside the root when nothing is swapped', async () => {
    race.around = async (opening) => await opening();
    expect(text(await directorySource(root).read('skills/brief/SKILL.md'))).toBe('# Brief\n');
  });

  it('reads nothing when a directory becomes a link to outside between the walk and the open', async () => {
    race.around = async (opening) => {
      swap();
      return await opening();
    };
    expect(text(await directorySource(root).read('skills/brief/SKILL.md'))).toBeUndefined();
  });

  it('reads nothing when the directory is put back straight after the open', async () => {
    race.around = async (opening) => {
      swap();
      const handle = await opening();
      restore();
      return handle;
    };
    expect(text(await directorySource(root).read('skills/brief/SKILL.md'))).toBeUndefined();
  });
});

/** Make the skill file inside the root the outside file itself, by a hard link. */
function hardLinked(): void {
  rmSync(join(root, 'skills', 'brief', 'SKILL.md'));
  linkSync(join(outside, 'SKILL.md'), join(root, 'skills', 'brief', 'SKILL.md'));
}

describe.runIf(process.platform === 'linux')(
  'where the kernel names the opened file by its descriptor',
  () => {
    it('reads a hard-linked file inside the root when nothing is swapped', async () => {
      hardLinked();
      race.around = async (opening) => await opening();
      const read = await directorySource(root).read('skills/brief/SKILL.md');
      expect(text(read)).toBe('outside the root\n');
    });

    it('reads nothing opened through a link outside, though the path put back names it', async () => {
      // Walked again, the path names the very file opened, so only the kernel's name refuses it.
      hardLinked();
      race.around = async (opening) => {
        swap();
        const handle = await opening();
        restore();
        return handle;
      };
      expect(text(await directorySource(root).read('skills/brief/SKILL.md'))).toBeUndefined();
    });
  },
);
