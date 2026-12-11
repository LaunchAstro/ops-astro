// SPDX-License-Identifier: AGPL-3.0-only
import { ReferenceExportError } from './reference-export.ts';
import type { Run } from './voice-import.ts';

import { type ReferenceImportDetail } from '../../packages/core-wire/src/reference-import.ts';
export type ReferenceImportReceipt = Pick<
  ReferenceImportDetail,
  'copied' | 'skipped' | 'planned' | 'refused'
> & {
  readonly applied: boolean;
  readonly totals: {
    readonly copied: number;
    readonly skipped: number;
    readonly planned: number;
    readonly refused: number;
  };
};

/** Reads only the export; file bytes go directly to the server-signed multipart destination. */
export async function importReferenceExport(
  _run: Run,
  _directory: string,
  _apply: boolean,
  _transfer: typeof globalThis.fetch = globalThis.fetch,
): Promise<{ readonly exit: number; readonly receipt: ReferenceImportReceipt }> {
  throw new ReferenceExportError('IMPORT_UNAVAILABLE');
}
