// SPDX-License-Identifier: AGPL-3.0-only
import type { TenantQuery } from '../tenancy/database.ts';
import { refuseCommand, type CommandRefusal } from '../register.ts';
import { lockClientTagType, noClientTag } from './client-tags.ts';

interface ChangeTag {
  readonly tagId: string;
  readonly actorId: string;
  readonly expectedRevision: unknown;
  /** Null deletes; a string renames. The command validates the name. */
  readonly name: string | null;
}

type Changed =
  | { readonly ok: false; readonly refusal: CommandRefusal }
  | {
      readonly ok: true;
      readonly oldRevision: number;
      readonly newRevision: number;
      readonly clientRecordIds: readonly string[];
    };

/** Type then tag: creation shares the type lock; links hold the tag FOR SHARE. */
export async function changeClientTag(tx: TenantQuery, change: ChangeTag): Promise<Changed> {
  const typeId = await lockClientTagType(tx);
  if (typeId === undefined) return { ok: false, refusal: noClientTag() };
  const [tag] = await tx.query<{ readonly revision: number }>(
    `select revision::int as revision from public.records
      where business_id = $1 and id = $2::uuid and record_type_id = $3 and deleted_at is null
      for update`,
    [tx.businessId, change.tagId, typeId],
  );
  if (tag === undefined) return { ok: false, refusal: noClientTag() };
  if (tag.revision !== change.expectedRevision)
    return {
      ok: false,
      refusal: refuseCommand(
        'VERSION_STALE',
        [],
        ['Read the tag list again before changing this tag.'],
      ),
    };
  const duplicate = await duplicateName(tx, typeId, change);
  if (duplicate !== undefined) return { ok: false, refusal: duplicate };
  const clients = await tx.query<{ readonly id: string }>(
    `select from_record_id::text as id from public.live_record_links
      where business_id = $1 and link_type = 'tag' and to_record_id = $2::uuid order by from_record_id`,
    [tx.businessId, change.tagId],
  );
  if (change.name === null)
    await tx.query(
      `delete from public.live_record_links where business_id = $1 and link_type = 'tag' and to_record_id = $2::uuid`,
      [tx.businessId, change.tagId],
    );
  const [written] = await tx.query<{ readonly revision: number }>(
    change.name === null
      ? `update public.records set deleted_at = clock_timestamp(), deleted_by_actor_id = $3::uuid, trash_batch_id = gen_random_uuid() where business_id = $1 and id = $2::uuid returning revision::int as revision`
      : `update public.records set data = jsonb_set(data, '{name}', to_jsonb($3::text)) where business_id = $1 and id = $2::uuid returning revision::int as revision`,
    change.name === null
      ? [tx.businessId, change.tagId, change.actorId]
      : [tx.businessId, change.tagId, change.name],
  );
  if (written === undefined) throw new Error('The locked tag disappeared');
  return {
    ok: true,
    oldRevision: tag.revision,
    newRevision: written.revision,
    clientRecordIds: clients.map((client) => client.id),
  };
}

/** The type lock prevents a concurrent rename or mint from taking this name. */
async function duplicateName(
  tx: TenantQuery,
  typeId: string,
  change: ChangeTag,
): Promise<CommandRefusal | undefined> {
  if (change.name === null) return undefined;
  const duplicate = await tx.query(
    `select 1 from public.records where business_id = $1 and record_type_id = $2
      and id <> $3::uuid and deleted_at is null and lower(btrim(data->>'name')) = lower($4)`,
    [tx.businessId, typeId, change.tagId, change.name],
  );
  return duplicate.length === 0
    ? undefined
    : refuseCommand(
        'FIELD_VALUE_INVALID',
        ['name'],
        ['This business already has a client tag with that name.'],
      );
}
