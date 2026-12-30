// SPDX-License-Identifier: AGPL-3.0-only
//
// A published voice pack's page in its client's Docs folder (#2934; migration 20261229110100): a
// new page every time, so a page already there is never written over, edited or not. The page
// keeps its client and its pack by keys of its own, set here and nowhere else, which say whose
// text it holds wherever a person moves it.
//
// The caller holds the client's lock and has written the pack in this transaction. Filing asks the
// writer's `docs:write` as every Docs write does, so publishing never writes a page its publisher
// could not write by hand.

import type { TenantQuery } from '../tenancy/database.ts';
import { openClientDocsFolder } from './client-folders.ts';
import { createDocsPage, type DocsWriter } from './store.ts';

export async function fileVoicePackPage(
  tx: TenantQuery,
  writer: DocsWriter,
  page: {
    readonly clientId: string;
    readonly voicePackId: string;
    readonly title: string;
    readonly body: string;
  },
): Promise<{ readonly kind: 'filed'; readonly pageId: string } | { readonly kind: 'not-granted' }> {
  const { clientId, voicePackId, title, body } = page;
  const folder = await openClientDocsFolder(tx, writer, { clientId });
  if (folder.kind === 'not-granted') return folder;
  if (folder.kind === 'no-client') throw new Error('a voice pack page: its held client is gone');
  const made = await createDocsPage(tx, writer, {
    folderId: folder.folderId,
    title,
    body,
    voicePack: { clientId, voicePackId },
  });
  if (made.kind === 'no-folder') throw new Error('a voice pack page: its held folder is gone');
  return made.kind === 'not-granted' ? made : { kind: 'filed', pageId: made.pageId };
}
