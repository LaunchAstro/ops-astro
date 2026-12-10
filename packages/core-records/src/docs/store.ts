// SPDX-License-Identifier: AGPL-3.0-only
//
// The Docs store (#2493 piece 1; migration 20261115002300): a business's folder tree, its pages
// as Markdown text, and one version row for every write.
//
// Every statement is filtered by the business the session set, on top of the tables' forced row
// security, so an identifier from another business is a folder or page that is not here. Docs are
// the business's own: the write's grant is asked at business scope (`coveredAt` with no party),
// so a grant held at one client covers none of it.
//
// Each write holds the caller's `docs:write` grants (`holdCoveringGrants`) and asks them again
// at the statement's own instant once its rows are locked: a grant revoked or expired while the
// write waited covers nothing. An update locks its page, then compares the version it read, so
// two saves from one version leave one and the other is told the page moved on. A page's move to
// another folder of the business (#2514) is such an update; folder renames and moves are in
// `folders.ts`.

import { randomUUID } from 'node:crypto';
import type { Subject } from '../authority/grants.ts';
import { coveredAt, holdCoveringGrants, type Covering } from '../site/covering.ts';
import type { TenantQuery } from '../tenancy/database.ts';
import { isUuid } from '../tenancy/ids.ts';

export const DOCS_COLLECTION = 'docs';

type Lost = { readonly kind: 'not-granted' };

const docsWrite = (subjects: readonly Subject[]): Covering => ({
  subjects,
  collection: DOCS_COLLECTION,
  action: 'write',
});

/** The caller's `docs:write` held for the transaction and asked again now, at business scope. */
export async function writeStands(tx: TenantQuery, subjects: readonly Subject[]): Promise<boolean> {
  const covering = docsWrite(subjects);
  await holdCoveringGrants(tx, covering);
  return await coveredAt(tx, covering, null);
}

/**
 * The caller's `docs:read` held for the transaction and asked now, at business scope (#2522): an
 * agent reads with its delegating person's grants, so it never reads more than they do.
 */
export async function readStands(tx: TenantQuery, subjects: readonly Subject[]): Promise<boolean> {
  const covering: Covering = { subjects, collection: DOCS_COLLECTION, action: 'read' };
  await holdCoveringGrants(tx, covering);
  return await coveredAt(tx, covering, null);
}

async function folderHere(tx: TenantQuery, folderId: string): Promise<boolean> {
  if (!isUuid(folderId)) return false;
  // Held until the write commits: a client's removal deletes its folder (#2930), so a removal
  // meanwhile waits and its cascade takes what is filed here, and one before is not found here.
  // A folder moved meanwhile (#2514) is still the business's, and a new folder or page under it
  // makes no cycle.
  const rows = await tx.query<{ readonly id: string }>(
    'select id from public.docs_folders where business_id = $1 and id = $2::uuid for key share',
    [tx.businessId, folderId],
  );
  return rows.length > 0;
}

export interface DocsWriter {
  readonly actorId: string;
  readonly subjects: readonly Subject[];
  /**
   * An agent's write (#2519): the task it works under and the delegation it holds, kept on the
   * folder or version row (20261115112100). `subjects` are then its delegating person's.
   */
  readonly agent?: { readonly taskId: string; readonly delegationId: string };
}

const agentPair = (writer: DocsWriter): readonly [string | null, string | null] => [
  writer.agent?.taskId ?? null,
  writer.agent?.delegationId ?? null,
];

export async function createDocsFolder(
  tx: TenantQuery,
  writer: DocsWriter,
  input: { readonly name: string; readonly parentId: string | null },
): Promise<
  | { readonly kind: 'created'; readonly folderId: string }
  | { readonly kind: 'no-parent' }
  | { readonly kind: 'taken' }
  | Lost
> {
  if (input.parentId !== null && !(await folderHere(tx, input.parentId))) {
    return { kind: 'no-parent' };
  }
  if (!(await writeStands(tx, writer.subjects))) return { kind: 'not-granted' };
  const rows = await tx.query<{ readonly id: string }>(
    `insert into public.docs_folders
       (business_id, id, parent_id, name, created_by_actor_id, task_id, delegation_id)
     values ($1, $2, $3::uuid, $4, $5, $6::uuid, $7::uuid)
     on conflict (business_id, coalesce(parent_id, business_id), lower(name))
       where client_id is null do nothing
     returning id`,
    [
      tx.businessId,
      randomUUID(),
      input.parentId?.toLowerCase() ?? null,
      input.name,
      writer.actorId,
      ...agentPair(writer),
    ],
  );
  const row = rows[0];
  return row === undefined ? { kind: 'taken' } : { kind: 'created', folderId: row.id };
}

async function appendVersion(
  tx: TenantQuery,
  page: {
    readonly id: string;
    readonly number: number;
    readonly title: string;
    readonly body: string;
  },
  writer: DocsWriter,
): Promise<void> {
  await tx.query(
    `insert into public.docs_page_versions
       (business_id, page_id, number, title, body, actor_id, task_id, delegation_id)
     values ($1, $2, $3, $4, $5, $6, $7::uuid, $8::uuid)`,
    [
      tx.businessId,
      page.id,
      page.number,
      page.title,
      page.body,
      writer.actorId,
      ...agentPair(writer),
    ],
  );
}

export async function createDocsPage(
  tx: TenantQuery,
  writer: DocsWriter,
  input: { readonly folderId: string; readonly title: string; readonly body: string },
): Promise<
  | { readonly kind: 'created'; readonly pageId: string; readonly version: 1 }
  | { readonly kind: 'no-folder' }
  | Lost
> {
  if (!(await folderHere(tx, input.folderId))) return { kind: 'no-folder' };
  if (!(await writeStands(tx, writer.subjects))) return { kind: 'not-granted' };
  const id = randomUUID();
  await tx.query(
    `insert into public.docs_pages
       (business_id, id, folder_id, title, body, version, created_by_actor_id, updated_by_actor_id)
     values ($1, $2, $3::uuid, $4, $5, 1, $6, $6)`,
    [tx.businessId, id, input.folderId.toLowerCase(), input.title, input.body, writer.actorId],
  );
  await appendVersion(tx, { id, number: 1, title: input.title, body: input.body }, writer);
  return { kind: 'created', pageId: id, version: 1 };
}

/** A page's new title, body, folder and version, and the version row that records it. */
async function savePage(
  tx: TenantQuery,
  next: Parameters<typeof appendVersion>[1],
  folderId: string,
  writer: DocsWriter,
): Promise<void> {
  await tx.query(
    `update public.docs_pages
        set title = $3, body = $4, version = $5, updated_by_actor_id = $6, updated_at = now(),
            folder_id = $7::uuid
      where business_id = $1 and id = $2`,
    [tx.businessId, next.id, next.title, next.body, next.number, writer.actorId, folderId],
  );
  await appendVersion(tx, next, writer);
}

export async function updateDocsPage(
  tx: TenantQuery,
  writer: DocsWriter,
  input: {
    readonly pageId: string;
    readonly expectedVersion: number;
    readonly title: string | undefined;
    readonly body: string | undefined;
    /** A move (#2514): the folder the page goes to, in this business. */
    readonly folderId?: string | undefined;
  },
): Promise<
  | { readonly kind: 'updated'; readonly version: number }
  | { readonly kind: 'no-page' }
  | { readonly kind: 'no-folder' }
  | { readonly kind: 'stale'; readonly version: number }
  | Lost
> {
  if (!isUuid(input.pageId)) return { kind: 'no-page' };
  const [page] = await tx.query<{
    readonly id: string;
    readonly title: string;
    readonly body: string;
    readonly folder_id: string;
    readonly version: number;
  }>(
    `select id, title, body, folder_id, version from public.docs_pages where business_id = $1 and id = $2 for update`,
    [tx.businessId, input.pageId.toLowerCase()],
  );
  if (page === undefined) return { kind: 'no-page' };
  const moving = input.folderId;
  if (moving !== undefined && !(await folderHere(tx, moving))) return { kind: 'no-folder' };
  if (!(await writeStands(tx, writer.subjects))) return { kind: 'not-granted' };
  if (page.version !== input.expectedVersion) return { kind: 'stale', version: page.version };
  const next = {
    id: page.id,
    number: page.version + 1,
    title: input.title ?? page.title,
    body: input.body ?? page.body,
  };
  await savePage(tx, next, moving?.toLowerCase() ?? page.folder_id, writer);
  return { kind: 'updated', version: next.number };
}

/** A folder in the tree: its parent, or none at the top; a client's (#2930) names its client. */
export interface DocsFolderRow {
  readonly id: string;
  readonly name: string;
  readonly parentId: string | null;
  readonly clientId?: string;
}

/** A page in the tree: its folder, title and version, never its body. */
export interface DocsPageEntry {
  readonly id: string;
  readonly folderId: string;
  readonly title: string;
  readonly version: number;
}

/** One page as a reader opens it: the Markdown body and the version a save starts from. */
export interface DocsPageRow extends DocsPageEntry {
  readonly body: string;
  readonly updatedAt: string;
}

/**
 * The business's folders and page titles (#2493 piece 2), by name; a client's by its client's. One
 * statement, one snapshot: a page filed in a folder just moved into a client's folder is never read
 * beside that folder's place before the move (#2930).
 */
export async function readDocsTree(
  tx: TenantQuery,
): Promise<{ readonly folders: DocsFolderRow[]; readonly pages: DocsPageEntry[] }> {
  const [tree] = await tx.query<{
    readonly folders: readonly (Omit<DocsFolderRow, 'clientId'> & { clientId: string | null })[];
    readonly pages: DocsPageEntry[];
  }>(
    `select coalesce((select json_agg(json_build_object('id', f.id::text, 'name', coalesce(c.name, f.name),
                     'parentId', f.parent_id::text, 'clientId', f.client_id::text)
                     order by lower(coalesce(c.name, f.name)), f.id)
              from public.docs_folders f
              left join public.clients c on c.business_id = f.business_id and c.id = f.client_id
             where f.business_id = $1), '[]'::json) as folders,
            coalesce((select json_agg(json_build_object('id', p.id::text, 'folderId', p.folder_id::text,
                     'title', p.title, 'version', p.version)
                     order by lower(p.title), p.id)
              from public.docs_pages p where p.business_id = $1), '[]'::json) as pages`,
    [tx.businessId],
  );
  return {
    folders: (tree?.folders ?? []).map(({ id, name, parentId, clientId }) =>
      clientId === null ? { id, name, parentId } : { id, name, parentId, clientId },
    ),
    pages: tree?.pages ?? [],
  };
}

/** One page of the business, or undefined for one that is missing or another business's. */
export async function readDocsPage(
  tx: TenantQuery,
  pageId: string,
): Promise<DocsPageRow | undefined> {
  if (!isUuid(pageId)) return undefined;
  const [row] = await tx.query<{
    readonly id: string;
    readonly folderId: string;
    readonly title: string;
    readonly body: string;
    readonly version: number;
    readonly updatedAt: Date;
  }>(
    `select id::text as "id", folder_id::text as "folderId", title, body, version,
            updated_at as "updatedAt"
       from public.docs_pages where business_id = $1 and id = $2`,
    [tx.businessId, pageId.toLowerCase()],
  );
  if (row === undefined) return undefined;
  const { id, folderId, title, body, version, updatedAt } = row;
  return { id, folderId, title, body, version, updatedAt: new Date(updatedAt).toISOString() };
}
