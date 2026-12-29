// SPDX-License-Identifier: AGPL-3.0-only
// Which lines our own files have: an error report names no other (`./sink.ts`).

import { readFileSync, statSync } from 'node:fs';

/** Each file's number of lines, read once: a deployed file does not change. */
const LINES = new Map<string, number>();
const LARGEST = 64 * 1024 * 1024;

/**
 * Whether the file at `path` has a line `lineno`. A message can forge a frame that names a file
 * of ours, and its line number is then whatever the message says, so only a line that is there
 * is sent. A path that cannot be read has none, and neither has a folder, a device or anything
 * else without a size of its own: a message must not make us read one without an end.
 */
export function hasLine(path: string, lineno: number): boolean {
  if (!Number.isInteger(lineno) || lineno < 1) return false;
  let lines = LINES.get(path);
  if (lines === undefined) {
    try {
      const file = statSync(path);
      if (!file.isFile() || file.size === 0 || file.size > LARGEST) return false;
      lines = readFileSync(path, 'utf8').split('\n').length;
    } catch {
      return false;
    }
    LINES.set(path, lines);
  }
  return lineno <= lines;
}
