// SPDX-License-Identifier: AGPL-3.0-only

export interface ReferenceExportFile {
  readonly voiceReferenceId: string;
  readonly clientId: string;
  readonly originalName: string;
  readonly type: string;
  readonly byteCount: number;
  readonly digest: string;
  readonly uploadedAt: string;
  readonly kind: 'writing' | 'visual' | 'brand_asset' | 'other';
  readonly direction: 'keep' | 'partly' | 'move_away' | 'unsure';
  readonly currentFit: 'current' | 'dated' | 'moved_on' | 'unsure';
  readonly likes: string;
  readonly dislikes: string;
  readonly desiredChanges: string;
}

export type ReferenceExportEntry =
  | { readonly kind: 'file'; readonly file: ReferenceExportFile }
  | {
      readonly kind: 'refused';
      readonly voiceReferenceId: string | null;
      readonly code: 'INVALID_REFERENCE' | 'DUPLICATE_REFERENCE';
    };

export type ReferenceExportFault =
  'EXPORT_UNREADABLE' | 'INVALID_MANIFEST' | 'FILE_UNREADABLE' | 'FILE_MISMATCH';

export class ReferenceExportError extends Error {
  readonly code: ReferenceExportFault;

  constructor(code: ReferenceExportFault) {
    super(code);
    this.name = 'ReferenceExportError';
    this.code = code;
  }
}

export interface ReferenceExport {
  readonly entries: readonly ReferenceExportEntry[];
  readFile(voiceReferenceId: string): Uint8Array;
}

export function openReferenceExport(_directory: string): ReferenceExport {
  throw new ReferenceExportError('EXPORT_UNREADABLE');
}
