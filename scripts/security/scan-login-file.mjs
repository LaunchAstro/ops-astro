// SPDX-License-Identifier: AGPL-3.0-only
import { renameSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { keep } from '../ops/owner-only-file.ts';

export { keep };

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
