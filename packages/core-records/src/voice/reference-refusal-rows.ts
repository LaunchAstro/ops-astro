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
    code: 'REFERENCE_SCAN_UNAVAILABLE',
    status: 501,
    meaning: 'The reference scanner is not available',
    source: 'CS-11.25 References',
  },
  {
    code: 'REFERENCE_SCAN_FAILED',
    status: 422,
    meaning: 'The reference did not pass its malware scan',
    source: 'CS-11.25 References',
  },
  {
    code: 'REFERENCES_PENDING',
    status: 409,
    meaning: 'A reference upload is still pending',
    source: 'CS-11.25 References',
  },
] as const;
