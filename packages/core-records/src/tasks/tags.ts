// SPDX-License-Identifier: AGPL-3.0-only
//
// The tag store (MP-4-11, CS-4.19 to CS-4.21; migration 0081), and a tag
// archived and brought back (#2209; migration 20261206080500).
//
// A tag is a name in the business's vocabulary; a task carries any of them
// once. Every statement here is filtered by the business the session set, on
// top of the tables' forced row security, so an identifier from another
// business is a tag or a task that is not here.
//
// **One name per business, whatever its case**, is the database's rule: the
// create inserts `on conflict do nothing` against the lower-cased index, so
// two creates of one name at once leave one tag and the other is told the
// name is taken. Adding a tag a task already carries is answered the same
// way, from the task and tag key.
//
// **An archived tag is set aside, never deleted.** The vocabulary leaves it
// out and no task takes it; a task already carrying it keeps it and may drop
// it, and its name stays taken. An archive updates the tag's row, and an add
// reads that row `for share`, so an add and an archive of one tag go one
// after the other: an add that waited on an archive finds the tag archived.
//
// Who may do any of this is the commands' question (`tag:write`,
// `tag:manage`, `task:write`); this store is told the actor and trusts it.

import { randomUUID } from 'node:crypto';
import { readableTaskIds, readableTaskParams } from '../authority/readable-scope.ts';
import type { Subject } from '../authority/grants.ts';
import type { TenantQuery } from '../tenancy/database.ts';
import { isUuid } from '../tenancy/ids.ts';

export interface Tag {
  readonly id: string;
  readonly name: string;
}

/** The longest tag name 0081 keeps. */
export const TAG_NAME_LIMIT = 40;

/**
 * The name a person meant: trimmed, 1 to 40 characters, no control
 * character. Anything else is undefined, never a guess.
 */
export function tagNameOf(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const name = value.trim();
  // oxlint-disable-next-line no-control-regex -- control characters are what it refuses
  if (name.length === 0 || name.length > TAG_NAME_LIMIT || /[\u0000-\u001F\u007F]/u.test(name)) {
    return undefined;
  }
  return name;
}

export async function createTag(
  tx: TenantQuery,
  input: { readonly name: string; readonly actorId: string },
): Promise<
  | { readonly kind: 'created'; readonly tag: Tag }
  | { readonly kind: 'taken'; readonly archived: boolean }
> {
  const rows = await tx.query<{ readonly id: string }>(
    `insert into public.tags (business_id, id, name, actor_id) values ($1, $2, $3, $4)
     on conflict (business_id, lower(name)) do nothing
     returning id`,
    [tx.businessId, randomUUID(), input.name, input.actorId],
  );
  const row = rows[0];
  if (row !== undefined) return { kind: 'created', tag: { id: row.id, name: input.name } };
  // The name is taken: say whether by an archived tag, which no list shows.
  const holder = await tx.query<{ readonly archived: boolean }>(
    `select archived_at is not null as archived from public.tags
      where business_id = $1 and lower(name) = lower($2)`,
    [tx.businessId, input.name],
  );
  return { kind: 'taken', archived: holder[0]?.archived === true };
}

/** The business's vocabulary, by name: the tags a task may take, so no archived one. */
export async function listTags(tx: TenantQuery): Promise<readonly Tag[]> {
  return await tx.query<Tag>(
    `select id, name from public.tags where business_id = $1 and archived_at is null
      order by lower(name), id`,
    [tx.businessId],
  );
}

/** The tags one task carries, by name. */
export async function tagsOfTask(tx: TenantQuery, taskId: string): Promise<readonly Tag[]> {
  if (!isUuid(taskId)) return [];
  return await tx.query<Tag>(
    `select g.id, g.name from public.task_tags t
       join public.tags g on g.business_id = t.business_id and g.id = t.tag_id
      where t.business_id = $1 and t.task_id = $2::uuid
      order by lower(g.name), g.id`,
    [tx.businessId, taskId],
  );
}

/**
 * Tags carried by the admitted tasks `readers` may still read, in each task's
 * canonical name order; null `readers` for a caller that has judged reach.
 */
export async function tagsOfTasks(
  tx: TenantQuery,
  taskIds: readonly string[],
  readers: readonly Subject[] | null,
): Promise<ReadonlyMap<string, readonly Tag[]>> {
  if (taskIds.length === 0) return new Map();
  const rows = await tx.query<Tag & { readonly task_id: string }>(
    `select t.task_id::text, g.id, g.name from public.task_tags t
       join public.tags g on g.business_id = t.business_id and g.id = t.tag_id
      where t.business_id = $1 and t.task_id = any(${readableTaskIds('$2::uuid[]', 3)})
      order by lower(g.name), g.id`,
    [tx.businessId, taskIds, ...readableTaskParams(readers)],
  );
  const tasks = new Map<string, Tag[]>();
  for (const row of rows) {
    const tags = tasks.get(row.task_id) ?? [];
    tags.push({ id: row.id, name: row.name });
    tasks.set(row.task_id, tags);
  }
  return tasks;
}

/**
 * A live task of this business carrying the id, and a tag of its vocabulary.
 *
 * The task is read `for share`, held to the end of the transaction: a trash
 * or purge holding the row makes this wait, and once it commits the row is
 * read again, deleted, so the tag never lands on a task that is gone. The
 * key lock a plain insert takes does not wait for a trash's update. The tag
 * is read `for share` for the same reason: an archive holding it makes this
 * wait, and the row read after is the archived one.
 */
async function bothHere(
  tx: TenantQuery,
  taskId: string,
  tagId: string,
): Promise<'task' | 'tag' | 'archived' | undefined> {
  if (!isUuid(taskId)) return 'task';
  if (!isUuid(tagId)) return 'tag';
  const task = await tx.query<{ readonly id: string }>(
    `select r.id from public.records r
       join public.record_types t on t.business_id = r.business_id and t.id = r.record_type_id
      where r.business_id = $1 and r.id = $2::uuid and r.deleted_at is null and t.key = 'task'
      for share of r`,
    [tx.businessId, taskId],
  );
  if (task.length === 0) return 'task';
  const tag = await tx.query<{ readonly archived: boolean }>(
    `select archived_at is not null as archived from public.tags
      where business_id = $1 and id = $2::uuid
      for share`,
    [tx.businessId, tagId],
  );
  if (tag[0] === undefined) return 'tag';
  return tag[0].archived ? 'archived' : undefined;
}

export async function addTaskTag(
  tx: TenantQuery,
  input: { readonly taskId: string; readonly tagId: string; readonly actorId: string },
): Promise<'added' | 'carried' | 'no-task' | 'no-tag' | 'archived'> {
  const missing = await bothHere(tx, input.taskId, input.tagId);
  if (missing === 'archived') return 'archived';
  if (missing !== undefined) return missing === 'task' ? 'no-task' : 'no-tag';
  const rows = await tx.query<{ readonly tag_id: string }>(
    `insert into public.task_tags (business_id, task_id, tag_id, actor_id)
     values ($1, $2, $3, $4)
     on conflict do nothing
     returning tag_id`,
    [tx.businessId, input.taskId, input.tagId, input.actorId],
  );
  return rows.length === 0 ? 'carried' : 'added';
}

export async function removeTaskTag(
  tx: TenantQuery,
  input: { readonly taskId: string; readonly tagId: string },
): Promise<'removed' | 'no-task' | 'not-carried'> {
  // An archived tag still comes off a task that carries it.
  const missing = await bothHere(tx, input.taskId, input.tagId);
  if (missing === 'task') return 'no-task';
  if (missing === 'tag') return 'not-carried';
  const rows = await tx.query<{ readonly tag_id: string }>(
    `delete from public.task_tags where business_id = $1 and task_id = $2 and tag_id = $3
     returning tag_id`,
    [tx.businessId, input.taskId, input.tagId],
  );
  return rows.length === 0 ? 'not-carried' : 'removed';
}

/**
 * The tag of this business set aside, or brought back: the row is held `for
 * no key update` before it is judged, so two archives of one tag go one after
 * the other and the second finds it archived. The time is the clock's when
 * the row is written, after any wait.
 */
export async function archiveTag(
  tx: TenantQuery,
  input: { readonly tagId: string; readonly actorId: string },
): Promise<'archived' | 'no-tag' | 'already'> {
  const held = await heldTag(tx, input.tagId);
  if (held === undefined) return 'no-tag';
  if (held.archived) return 'already';
  await tx.query(
    `update public.tags set archived_at = clock_timestamp(), archived_by_actor_id = $3
      where business_id = $1 and id = $2::uuid`,
    [tx.businessId, input.tagId, input.actorId],
  );
  return 'archived';
}

export async function unarchiveTag(
  tx: TenantQuery,
  input: { readonly tagId: string },
): Promise<'unarchived' | 'no-tag' | 'not-archived'> {
  const held = await heldTag(tx, input.tagId);
  if (held === undefined) return 'no-tag';
  if (!held.archived) return 'not-archived';
  await tx.query(
    `update public.tags set archived_at = null, archived_by_actor_id = null
      where business_id = $1 and id = $2::uuid`,
    [tx.businessId, input.tagId],
  );
  return 'unarchived';
}

async function heldTag(
  tx: TenantQuery,
  tagId: string,
): Promise<{ readonly archived: boolean } | undefined> {
  if (!isUuid(tagId)) return undefined;
  const rows = await tx.query<{ readonly archived: boolean }>(
    `select archived_at is not null as archived from public.tags
      where business_id = $1 and id = $2::uuid
      for no key update`,
    [tx.businessId, tagId],
  );
  return rows[0];
}
