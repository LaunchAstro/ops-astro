// SPDX-License-Identifier: AGPL-3.0-only
//
// A Docs folder for each client (#2930; migration 20261213102200): made the first time the
// client's Docs are opened, and the same folder every time after.
//
// The client must be one of this business's, read by the session's business on top of the
// tables' forced row security, so another business's client is the same `no-client` a made-up id
// gets. The caller's `docs:write` is asked at business scope once the client is read, as every
// Docs write asks it: Docs stay the business's own, and a business-wide grant reaches every
// client of the business, so the folder shows nothing its writer could not already reach.
//
// One folder per client is the unique index's rule, not a read made first: two first opens at
// once insert once, and the second's insert does nothing and reads the first's folder. The
// folder sits at the top of the tree; its stored name is the client's, cut to a folder name's
// shape, and the tree reads the client's own name in its place (`readDocsTree`).
//
// A voice pack's page (#2934) is its client's by its own key, wherever a person moves it, so an
// agent is refused it by that key as it is a page in a client's folder.
//
// An agent reaches none of it yet: `held` names every client's folder and every folder under one,
// which the agent's Docs reads and writes leave out (`docs-agent.ts`), so a client's material filed
// there never reaches an agent before its reach honours that client's privacy. Each agent read
// judges a page and the folders in one statement, one snapshot, so a folder a person moves
// meanwhile is judged where that read found it.

import { randomUUID } from 'node:crypto';
import type { TenantQuery } from '../tenancy/database.ts';
import { isUuid } from '../tenancy/ids.ts';
import { DOCS_NAME_LIMIT } from './text.ts';
import { holdDocsFolder } from './hold-folder.ts';
import {
  writeStands,
  type DocsFolderRow,
  type DocsPageEntry,
  type DocsPageRow,
  type DocsWriter,
} from './store.ts';

/** The client's folder, or none yet. */
async function folderOf(tx: TenantQuery, clientId: string): Promise<string | undefined> {
  const [row] = await tx.query<{ readonly id: string }>(
    'select id::text as "id" from public.docs_folders where business_id = $1 and client_id = $2',
    [tx.businessId, clientId],
  );
  return row?.id;
}

export async function openClientDocsFolder(
  tx: TenantQuery,
  writer: DocsWriter,
  input: { readonly clientId: string },
): Promise<
  | { readonly kind: 'opened'; readonly folderId: string; readonly created: boolean }
  | { readonly kind: 'no-client' }
  | { readonly kind: 'not-granted' }
> {
  if (!isUuid(input.clientId)) return { kind: 'no-client' };
  const clientId = input.clientId.toLowerCase();
  // Held until the open commits: a client removed meanwhile waits, and its folder goes with it; one
  // removed first is not found here.
  const clients = await tx.query<{ readonly id: string }>(
    'select id from public.clients where business_id = $1 and id = $2 for key share',
    [tx.businessId, clientId],
  );
  if (clients.length === 0) return { kind: 'no-client' };
  if (!(await writeStands(tx, writer.subjects))) return { kind: 'not-granted' };
  const made = await tx.query<{ readonly id: string }>(
    `insert into public.docs_folders
       (business_id, id, parent_id, name, client_id, created_by_actor_id)
     select c.business_id, $3::uuid, null,
            coalesce(nullif(btrim(left(btrim(regexp_replace(c.name, '[[:cntrl:]]', ' ', 'g')),
                                       $4::int)), ''), 'Client'),
            c.id, $5
       from public.clients c
      where c.business_id = $1 and c.id = $2
     on conflict (business_id, client_id) where client_id is not null do nothing
     returning id::text as "id"`,
    [tx.businessId, clientId, randomUUID(), DOCS_NAME_LIMIT, writer.actorId],
  );
  const created = made[0]?.id;
  if (created !== undefined) return { kind: 'opened', folderId: created, created: true };
  const folderId = await folderOf(tx, clientId);
  if (folderId === undefined) throw new Error("a client's Docs folder was neither made nor found");
  return { kind: 'opened', folderId, created: false };
}

/** Every folder that is a client's own or sits anywhere under one: a statement's opening. */
const HELD = `with recursive held as (
       select id from public.docs_folders where business_id = $1 and client_id is not null
       union
       select f.id from public.docs_folders f join held h on f.parent_id = h.id
        where f.business_id = $1
     )`;

/**
 * The folders that are a client's own or sit under one, the folder `pageId` sits in and whether
 * that page is a client's by its own key, read in one statement: what an agent's Docs writes leave
 * out, judged on one snapshot.
 */
export async function clientFolderView(
  tx: TenantQuery,
  pageId: string | undefined,
): Promise<{
  readonly held: ReadonlySet<string>;
  readonly pageFolderId: string | undefined;
  readonly pageIsClients: boolean;
}> {
  const page = pageId !== undefined && isUuid(pageId) ? pageId.toLowerCase() : null;
  const [row] = await tx.query<{
    readonly held: readonly string[];
    readonly pageFolderId: string | null;
    readonly pageIsClients: boolean;
  }>(
    `${HELD}
     select coalesce((select json_agg(id::text) from held), '[]'::json) as held,
            (select folder_id::text from public.docs_pages
              where business_id = $1 and id = $2::uuid) as "pageFolderId",
            exists (select 1 from public.docs_pages
                     where business_id = $1 and id = $2::uuid
                       and client_id is not null) as "pageIsClients"`,
    [tx.businessId, page],
  );
  return {
    held: new Set(row?.held ?? []),
    pageFolderId: row?.pageFolderId ?? undefined,
    pageIsClients: row?.pageIsClients ?? false,
  };
}

/** The page a write names, held `for update` so no person moves it while the write is judged. */
export async function holdDocsPage(
  tx: TenantQuery,
  pageId: string | undefined,
  destination?: string,
): Promise<string | undefined> {
  if (pageId === undefined || !isUuid(pageId)) return undefined;
  if (destination !== undefined) await holdDocsFolder(tx, destination);
  const [row] = await tx.query<{ readonly folderId: string }>(
    `select folder_id::text as "folderId" from public.docs_pages
      where business_id = $1 and id = $2 for update`,
    [tx.businessId, pageId.toLowerCase()],
  );
  return row?.folderId;
}

/** One page of no client, by its key or its folder, judged with the folders in one statement, or none. */
export async function readPageOutsideClientFolders(
  tx: TenantQuery,
  pageId: string,
): Promise<DocsPageRow | undefined> {
  if (!isUuid(pageId)) return undefined;
  const [row] = await tx.query<Omit<DocsPageRow, 'updatedAt'> & { readonly updatedAt: Date }>(
    `${HELD}
     select p.id::text as "id", p.folder_id::text as "folderId", p.title, p.body, p.version,
            p.updated_at as "updatedAt"
       from public.docs_pages p
      where p.business_id = $1 and p.id = $2 and p.client_id is null
        and not exists (select 1 from held h where h.id = p.folder_id)`,
    [tx.businessId, pageId.toLowerCase()],
  );
  if (row === undefined) return undefined;
  const { id, folderId, title, body, version, updatedAt } = row;
  return { id, folderId, title, body, version, updatedAt: new Date(updatedAt).toISOString() };
}

/**
 * The folders of one tree read that are a client's own or sit anywhere under one, worked out from
 * that read's own rows: a folder a person moves into or out of a client's folder while the tree is
 * read is judged where the read found it, so a client's folder never shows as another's parent.
 */
export function clientFoldersIn(tree: {
  readonly folders: readonly DocsFolderRow[];
}): ReadonlySet<string> {
  const children = new Map<string, string[]>();
  for (const folder of tree.folders) {
    if (folder.parentId === null) continue;
    children.set(folder.parentId, [...(children.get(folder.parentId) ?? []), folder.id]);
  }
  const held = new Set<string>();
  const waiting = tree.folders.filter((folder) => folder.clientId !== undefined).map((f) => f.id);
  for (let next = waiting.pop(); next !== undefined; next = waiting.pop()) {
    if (held.has(next)) continue;
    held.add(next);
    waiting.push(...(children.get(next) ?? []));
  }
  return held;
}

/** A tree with the folders in `held`, the pages in them and every client's own page left out. */
export function treeWithout<
  T extends {
    readonly folders: readonly DocsFolderRow[];
    readonly pages: readonly DocsPageEntry[];
  },
>(tree: T, held: ReadonlySet<string>): T {
  return {
    ...tree,
    folders: tree.folders.filter((folder) => !held.has(folder.id)),
    pages: tree.pages.filter((page) => page.clientId === undefined && !held.has(page.folderId)),
  };
}
