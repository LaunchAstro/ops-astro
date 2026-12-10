// SPDX-License-Identifier: AGPL-3.0-only
import { closeSync, fchmodSync, openSync, renameSync, rmSync, writeSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

/** Owner-only, a file there before included: emptied and narrowed before the text goes in. */
export function keep(file, text, flags = 'w') {
  const fd = openSync(file, flags, 0o600);
  try {
    fchmodSync(fd, 0o600);
    writeSync(fd, text);
  } finally {
    closeSync(fd);
  }
}

/** A failed replacement leaves the previous recovery record intact. */
export function confirm(file, record) {
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    keep(temporary, JSON.stringify({ ...record, creation: 'confirmed' }), 'wx');
    renameSync(temporary, file);
  } finally {
    rmSync(temporary, { force: true });
  }
}
