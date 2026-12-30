// SPDX-License-Identifier: AGPL-3.0-only
//
// The matrix's page of a client's voice pack (#4234), kept apart from `role-case-onboarding.ts` for
// the per-file cap. A harness, not a suite: nothing here runs on its own.

import { randomUUID } from 'node:crypto';
import type { BodyContext } from './role-case-bodies.ts';

/** The Docs page that `publish` files, edited once by the admin, so it is a round to publish. */
export async function editedPage(
  context: BodyContext,
  publish: Record<string, unknown>,
): Promise<{ readonly pageId: string; readonly packId: string }> {
  const published = await context.asPerson('voice_pack.publish', publish);
  const { pageId, packId } = (published.body['detail'] ?? {}) as Readonly<Record<string, unknown>>;
  const read = await context.asPerson('docs.page', { pageId });
  const { body } = (read.body['document'] ?? {}) as { readonly body?: string };
  await context.asPerson('docs.update_page', {
    pageId,
    expectedVersion: 1,
    body: `${String(body)}\nThe matrix wrote this.\n`,
  });
  return {
    pageId: typeof pageId === 'string' ? pageId : randomUUID(),
    packId: typeof packId === 'string' ? packId : randomUUID(),
  };
}
