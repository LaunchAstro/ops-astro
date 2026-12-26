// SPDX-License-Identifier: AGPL-3.0-only
//
// How an operator's script keeps a file that holds a secret. The file is its
// owner's alone before the text goes in, one already there included, and it is
// the file at that path: a link is refused, never followed (#449, #3247).

import {
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  ftruncateSync,
  openSync,
  writeFileSync,
} from 'node:fs';

/** `wx` refuses a file already there; `w` empties and narrows it first. */
export function keep(file: string, text: string, flags: 'w' | 'wx' = 'w'): void {
  const { O_WRONLY, O_CREAT, O_EXCL, O_NOFOLLOW, O_NONBLOCK } = constants;
  // Not O_TRUNC: nothing is emptied before it is known to be a plain file.
  // O_NONBLOCK: a pipe left at the path is refused rather than waited on.
  const how = O_WRONLY | O_CREAT | O_NOFOLLOW | O_NONBLOCK | (flags === 'wx' ? O_EXCL : 0);
  const fd = open(file, how);
  try {
    if (!fstatSync(fd).isFile()) throw notPlain(file);
    fchmodSync(fd, 0o600);
    ftruncateSync(fd);
    writeFileSync(fd, text);
  } finally {
    closeSync(fd);
  }
}

function open(file: string, how: number): number {
  try {
    return openSync(file, how, 0o600);
  } catch (error) {
    // A link, or a pipe nobody reads.
    const code = (error as NodeJS.ErrnoException).code;
    throw code === 'ELOOP' || code === 'ENXIO' ? notPlain(file) : error;
  }
}

function notPlain(file: string): Error {
  return new Error(
    `${file} is a link or not a plain file, so nothing was written: remove it first`,
  );
}
