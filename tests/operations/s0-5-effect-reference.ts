// SPDX-License-Identifier: AGPL-3.0-only
//
// S0-5 effect metadata, the client reference writes (#2735). The role-case recipe for
// `reference.upload_complete` completes the upload while preparing, so its own call is a replay
// that changes no row: here the reference is left uploaded and the call completes it, past a
// passing scanner (the default seam refuses until #2127). `reference.upload_parts` writes no row.

import { randomUUID } from 'node:crypto';
import { withReferenceScanner } from '../../packages/core-commands/src/index.ts';
import type { CommandDeclaration } from '../../packages/core-wire/src/index.ts';
import type { Answer } from '../acceptance/world.ts';
import { PASSING_SCANNER, uploadedReference } from '../acceptance/reference-bodies.ts';
import type { Harness } from '../acceptance/role-case-harness.ts';
import type { Prepared } from '../acceptance/role-case-bodies.ts';

/** The no-change writes, with `reference.upload_parts`: it signs part URLs and writes no row. */
export const withReferences = (
  noChange: Readonly<Record<string, string>>,
): Readonly<Record<string, string>> => ({
  ...noChange,
  'reference.upload_parts':
    'it re-signs part URLs at the store and writes no row (tests/records/client-references-replay.test.ts)',
});

/** The positive recipe, or for completion a reference left uploaded. */
export async function referenceAwareBody(
  harness: Harness,
  declaration: CommandDeclaration,
): Promise<Prepared> {
  if (declaration.name !== 'reference.upload_complete') {
    return await harness.positiveBody(declaration);
  }
  const made = await harness.asPerson('client.create', { name: `s0-5 effects ${randomUUID()}` });
  const clientId = String((made.body['detail'] as Record<string, unknown>)['clientId']);
  return { body: { referenceId: await uploadedReference(harness, clientId) } };
}

/** Runs the call, past a passing scanner where it completes a reference. */
export async function scannedCall(name: string, call: () => Promise<Answer>): Promise<Answer> {
  return name === 'reference.upload_complete'
    ? await withReferenceScanner(PASSING_SCANNER, call)
    : await call();
}
