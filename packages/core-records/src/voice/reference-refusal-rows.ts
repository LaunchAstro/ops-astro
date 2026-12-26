// SPDX-License-Identifier: AGPL-3.0-only
export const REFERENCE_REFUSAL_ROWS = [
  {
    code: 'REFERENCE_NOT_READY',
    status: 409,
    meaning: 'The reference is not ready for download',
    source: 'CS-11.25 References',
  },
  {
    code: 'TYPE_MISMATCH',
    status: 422,
    meaning: 'The stored reference type differs from its declaration',
    source: 'CS-11.25 References',
  },
  {
    code: 'UPLOADS_PAUSED',
    status: 409,
    meaning: 'Reference uploads are paused while files cannot be checked',
    source: 'CS-11.25 References',
  },
] as const;
