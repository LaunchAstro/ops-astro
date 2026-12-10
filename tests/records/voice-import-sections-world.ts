// SPDX-License-Identifier: AGPL-3.0-only
//
// What the voice app sections proofs add to `brand-voice-import-world.ts`: a made-up standalone
// Scaling Roadmap (answers keyed by question source id), made-up consent receipts, a space
// carrying them, a sections call over the person route and on the agent path, and the copied
// receipts and the client's AI permission read from the database. Every name, answer and
// receipt is made up; none comes from the voice app's data.

import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import { VOICE_V5 } from '../../packages/core-records/src/voice/index.ts';
import type { Answer } from '../acceptance/world.ts';
import { harness } from '../authority/c32-clients-world.ts';
import { said, type Said } from './brand-voice-world.ts';
import {
  importAsAgent,
  importSpace,
  importStored,
  space,
  type ExportSpace,
  type ImportOptions,
} from './brand-voice-import-world.ts';

export const ROADMAP_VERSION = 'roadmap-2026-10-13-v1';

/** The Scaling Roadmap section's questions in v5, in order: their source ids and codes. */
export const ROADMAP_QUESTIONS: readonly { readonly sourceId: string; readonly code: string }[] =
  VOICE_V5.questions
    .filter((question) => question.section === 'Scaling Roadmap')
    .map(({ sourceId, code }) => ({ sourceId, code }));

const YN = ['Yes', 'No', 'Not sure'] as const;

/** A roadmap of the first `count` questions answered, each note carrying `marker`. */
export function roadmapOf(
  marker: string,
  count: number = ROADMAP_QUESTIONS.length,
): { readonly version: string; readonly answers: Readonly<Record<string, Said>> } {
  return {
    version: ROADMAP_VERSION,
    answers: Object.fromEntries(
      ROADMAP_QUESTIONS.slice(0, count).map(({ sourceId }, at) => [
        sourceId,
        said(YN[at % YN.length], '', `${marker} ${sourceId}`),
      ]),
    ),
  };
}

/** The same roadmap keyed by v5 question code, as `questionnaire.get` reads it back. */
export const byCode = (roadmap: ReturnType<typeof roadmapOf>): Readonly<Record<string, Said>> =>
  Object.fromEntries(
    ROADMAP_QUESTIONS.filter(({ sourceId }) => Object.hasOwn(roadmap.answers, sourceId)).map(
      ({ sourceId, code }) => [code, roadmap.answers[sourceId] as Said],
    ),
  );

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

/** A space of the export with its other sections, and its brand voice answers unless `bare`. */
export const sectionsSpace = (
  clientId: string,
  marker: string,
  sections: {
    readonly roadmap?: ReturnType<typeof roadmapOf>;
    readonly consents?: readonly ExportReceipt[];
    readonly bare?: boolean;
  },
): ExportSpace & Readonly<Record<string, unknown>> => {
  const { bare = false, ...carried } = sections;
  const base = space(clientId, marker);
  return bare
    ? { ...base, answers: {}, unmapped: [], submittedAt: null, ...carried }
    : { ...base, ...carried };
};

/** `questionnaire.import` of one client's sections over the person route; a dry run unless `apply`. */
export const importSections = async (
  clientId: string,
  sections: Readonly<Record<string, unknown>>,
  options: ImportOptions = {},
): Promise<Answer> =>
  await importSpace(
    { clientId, spaceCode: `space-${randomUUID().slice(0, 8)}`, ...sections },
    options,
  );

/** A sections call on the agent path, under a delegation or a bare credential. */
export const importSectionsAsAgent = async (
  clientId: string,
  sections: Readonly<Record<string, unknown>>,
  delegation?: string,
): Promise<Answer> =>
  await importAsAgent({ clientId, spaceCode: 'space-agent', apply: true, ...sections }, delegation);

/** Every table an import writes, each as a digest, with every copied consent receipt. */
export const sectionsStored = async (): Promise<readonly unknown[]> => [
  ...(await importStored()),
  await harness.world.db.admin.execute(
    `select md5(coalesce(string_agg(t::text, '|' order by t::text), '')) as digest
       from public.client_voice_consents t`,
  ),
];

/** The client's AI permission as held: model use and its providers. */
export async function aiPermissionOf(clientId: string): Promise<unknown> {
  const [row] = await harness.world.db.admin.execute(
    'select model_egress, model_providers from public.clients where id = $1',
    [clientId],
  );
  return row;
}

/** The receipts as `questionnaire.get` reads them back, latest revision first. */
export const readBack = (receipts: readonly ExportReceipt[]): readonly unknown[] =>
  receipts
    .toSorted((one, two) => two.revision - one.revision)
    .map((one) => expect.objectContaining({ ...one, copiedFrom: 'voice_app' }));
