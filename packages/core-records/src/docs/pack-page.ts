// SPDX-License-Identifier: AGPL-3.0-only
//
// A published voice pack's page in its client's Docs folder (#2934; migration 20261229110100), and
// the same page read back when it is published as the next round (#4234). A publish files a
// new page every time, so a page already there is never written over, edited or not. The page
// keeps its client and its pack by keys of its own, set here and nowhere else, which say whose
// text it holds wherever a person moves it.
//
// The caller holds the client's lock and has written the pack in this transaction. Filing asks the
// writer's `docs:write` as every Docs write does, so publishing never writes a page its publisher
// could not write by hand.

import type { TenantQuery } from '../tenancy/database.ts';
import { isUuid } from '../tenancy/ids.ts';
import { holdDocsPage, openClientDocsFolder } from './client-folders.ts';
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

/** A voice pack's page as a publish reads it (#4234): whose it is comes from its own key. */
export interface PackPage {
  readonly clientId: string;
  readonly body: string;
  readonly version: number;
  /** Whether it still lies in that client's folder, or in one under it. */
  readonly inFolder: boolean;
}

/** The page, or undefined for one that is no voice pack's, missing or another business's. */
export async function readPackPage(tx: TenantQuery, pageId: string): Promise<PackPage | undefined> {
  if (!isUuid(pageId)) return undefined;
  const [page] = await tx.query<PackPage>(
    `with recursive above as (
       select f.id, f.parent_id, f.client_id
         from public.docs_folders f
         join public.docs_pages p on p.business_id = f.business_id and p.folder_id = f.id
        where p.business_id = $1 and p.id = $2::uuid
       union
       select f.id, f.parent_id, f.client_id
         from public.docs_folders f join above a on f.id = a.parent_id
        where f.business_id = $1
     )
     select p.client_id::text as "clientId", p.body, p.version,
            exists (select 1 from above a where a.client_id = p.client_id) as "inFolder"
       from public.docs_pages p
      where p.business_id = $1 and p.id = $2::uuid and p.client_id is not null`,
    [tx.businessId, pageId.toLowerCase()],
  );
  return page;
}

/**
 * The same page held to the end of the transaction, its folders before it as every Docs save holds
 * them, so no edit or move of it commits while it is published. A move that got in between the
 * two holds made a new version, which the version a publish names refuses.
 */
export async function holdPackPage(tx: TenantQuery, pageId: string): Promise<PackPage | undefined> {
  if (!isUuid(pageId)) return undefined;
  const [found] = await tx.query<{ readonly folderId: string }>(
    `select folder_id::text as "folderId" from public.docs_pages
      where business_id = $1 and id = $2::uuid`,
    [tx.businessId, pageId.toLowerCase()],
  );
  if (found === undefined) return undefined;
  await holdDocsPage(tx, pageId, found.folderId);
  return await readPackPage(tx, pageId);
}
