// SPDX-License-Identifier: AGPL-3.0-only
//
// AW-04: the instruction root the plan accept reads from.
//
// The server holds the instruction files in one read-only directory, named on
// the process by `OPS_ASTRO_INSTRUCTION_ROOT`; no caller supplies bytes or a
// root. A path is a plain relative name inside it (`isInstructionPath`). Every
// segment is looked at without following links, so a symlink anywhere on the
// way, a name that resolves outside the root, a directory and a missing file
// all read as nothing, which the manifest capture answers
// `DEFINITION_UNAVAILABLE`; the root itself unreachable is the store down, the
// same code naming the fault as ours (`storeUnavailable`). The file is opened
// without following a link and read once, through the handle that was checked.
//
// C33's `definition_version` replaces this source when it is built: runs then
// pin a definition version in the same slot (`0192_bootstrap_pins`), and the
// directory goes.

import { constants } from 'node:fs';
import { access, lstat, open, readlink, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, join, sep } from 'node:path';
import { isInstructionPath, type InstructionSource } from './definitions.ts';

export const INSTRUCTION_ROOT_VARIABLE = 'OPS_ASTRO_INSTRUCTION_ROOT';

/** Whether every segment of `path` under `root` is a directory or, last, a plain file. */
async function plainSegments(root: string, path: string): Promise<boolean> {
  const segments = path.split('/');
  let at = root;
  for (const [index, segment] of segments.entries()) {
    at = join(at, segment);
    // Sequential: each segment is checked before the next is named.
    // eslint-disable-next-line no-await-in-loop
    const found = await lstat(at);
    const last = index === segments.length - 1;
    if (last ? !found.isFile() : !found.isDirectory()) return false;
  }
  return true;
}

/** Where Linux names the opened file (`/proc/self/fd`), it is inside `base`; elsewhere, unasked. */
async function openedInside(fd: number, base: string): Promise<boolean> {
  let at: string;
  try {
    at = await readlink(`/proc/self/fd/${fd}`);
  } catch {
    return true;
  }
  return at.startsWith(base + sep);
}

async function readInside(root: string, path: string): Promise<Uint8Array | undefined> {
  if (!isInstructionPath(path)) return undefined;
  try {
    const base = await realpath(root);
    if (dirname(base) === base) return undefined;
    if (!(await plainSegments(base, path))) return undefined;
    const full = join(base, path);
    if (!(await realpath(full)).startsWith(base + sep)) return undefined;
    const handle = await open(full, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const opened = await handle.stat();
      if (!opened.isFile()) return undefined;
      // O_NOFOLLOW guards only the last segment: a directory swapped for a link between the
      // walk and the open is followed (#460). The file opened must be the one the path names
      // now, walked again without links; and where the kernel names it, inside the root.
      if (!(await plainSegments(base, path))) return undefined;
      const named = await lstat(full);
      if (named.dev !== opened.dev || named.ino !== opened.ino) return undefined;
      if (!(await openedInside(handle.fd, base))) return undefined;
      return new Uint8Array(await handle.readFile());
    } finally {
      await handle.close();
    }
  } catch {
    return undefined;
  }
}

/** Whether `root` is a directory this process can list and read, now. */
async function reachable(root: string): Promise<boolean> {
  try {
    const at = await realpath(root);
    if (dirname(at) === at) return false;
    await access(at, constants.R_OK | constants.X_OK);
    return (await lstat(at)).isDirectory();
  } catch {
    return false;
  }
}

/** The files under `root`, read-only. */
export function directorySource(root: string): InstructionSource {
  return {
    read: async (path) => await readInside(root, path),
    available: async () => await reachable(root),
  };
}

/** The process's instruction root, or `undefined` when none is configured (or it is not absolute). */
export function configuredInstructionSource(
  env: Readonly<Record<string, string | undefined>> = process.env,
): InstructionSource | undefined {
  const root = env[INSTRUCTION_ROOT_VARIABLE] ?? '';
  return root !== '' && isAbsolute(root) ? directorySource(root) : undefined;
}
