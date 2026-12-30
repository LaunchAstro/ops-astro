// SPDX-License-Identifier: AGPL-3.0-only
//
// One made-up consent receipt, apart from the worlds that open a database, so that a test which
// needs none can build one too.

/** One made-up consent receipt as the voice app's export writes it. */
export interface ExportReceipt {
  readonly revision: number;
  readonly noticeVersion: string;
  readonly termsAgreed: boolean;
  readonly privacyAcknowledged: boolean;
  readonly allowExternalAi: boolean;
  readonly acceptedAt: string;
  readonly recordedAt: string;
  readonly privacyVersion: string;
  readonly privacySourceUrl: string;
  readonly privacySourceSha256: string;
  readonly termsSourceUrl: string;
  readonly termsPolicyId: string;
  readonly termsSnapshotSha256: string;
}

export const receipt = (revision: number, options: Partial<ExportReceipt> = {}): ExportReceipt => ({
  revision,
  noticeVersion: 'voice-consent-2026-10-11-v1',
  termsAgreed: true,
  privacyAcknowledged: true,
  allowExternalAi: revision % 2 === 1,
  acceptedAt: '2026-10-11T04:05:06.000Z',
  recordedAt: `2026-10-${String(11 + revision).padStart(2, '0')}T04:05:06.000Z`,
  privacyVersion: 'Version 1.0, made up for a test',
  privacySourceUrl: 'https://example.test/privacy',
  privacySourceSha256: 'a'.repeat(64),
  termsSourceUrl: 'https://example.test/terms',
  termsPolicyId: 'made-up-policy',
  termsSnapshotSha256: 'b'.repeat(64),
  ...options,
});
