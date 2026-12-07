// SPDX-License-Identifier: AGPL-3.0-only
//
// A client's record changed (#2642): the `client` record sharing the client's
// id, changed by `record.update`
// (migration 20261208100000). The client row is the anchor: it is locked
// first, as `client.archive` locks it, so an archive and an edit never cross,
// and an archived client's record reads and never changes.
//
// Who may reach which client is asked by the caller before this runs; here an
// id of another business, of a task or of nothing answers alike, NOT_FOUND.

import { refuseCommand, type CommandRefusal } from '../register.ts';
import type { TenantQuery } from '../tenancy/database.ts';
import { readFieldDefinitions } from '../records/field-store.ts';
import { refuseGenericWrite } from '../records/fields.ts';
import { writeRecordData } from '../records/data-write.ts';
import { clientAnchorOf, type ClientAnchor } from './client-record-read.ts';
import { checkValue, formatOf } from './client-fields.ts';

const notFound = (): CommandRefusal =>
  refuseCommand(
    'NOT_FOUND',
    ['recordId'],
    ['No client record of this business carries that identifier.'],
  );

export interface RecordUpdate {
  readonly recordId: string;
  readonly expectedRevision: unknown;
  readonly fields: Readonly<Record<string, unknown>>;
  readonly actorId: string;
  readonly operationId: string;
  /** An agent's write: refused on a client with "no agent edits" on. */
  readonly byAgent: boolean;
}

export interface FieldChange {
  readonly key: string;
  readonly from: unknown;
  readonly to: unknown;
}

export type RecordUpdated =
  | { readonly ok: true; readonly revision: number; readonly changed: readonly FieldChange[] }
  | { readonly ok: false; readonly refusal: CommandRefusal };

const refusing = (refusal: CommandRefusal): RecordUpdated => ({ ok: false, refusal });

const invalid = (key: string, fix: string): RecordUpdated =>
  refusing(refuseCommand('FIELD_VALUE_INVALID', [key], [fix]));

/** Whether a person is a member of this business's team now, for the owner field. */
async function isTeamMember(tx: TenantQuery, personId: string): Promise<boolean> {
  const rows = await tx.query<{ readonly id: string }>(
    `select m.id from public.memberships m
      where m.business_id = $1 and m.person_id = $2::uuid and m.active`,
    [tx.businessId, personId],
  );
  return rows.length === 1;
}

/** The checked values, or the first refusal by field key order. */
async function checkedValues(
  tx: TenantQuery,
  typeId: string,
  fields: Readonly<Record<string, unknown>>,
): Promise<Map<string, unknown> | RecordUpdated> {
  const keys = Object.keys(fields).toSorted();
  const defs = await readFieldDefinitions(tx, typeId);
  const generic = refuseGenericWrite(defs, keys);
  if (generic !== undefined) return refusing(generic);
  const values = new Map<string, unknown>();
  for (const key of keys) {
    const def = defs.find((each) => each.key === key);
    const checked = checkValue(key, def?.valueType ?? 'text', fields[key]);
    if (!checked.ok) return invalid(key, checked.fix);
    const person = formatOf(key, def?.valueType ?? 'text') === 'person' && checked.value !== null;
    // oxlint-disable-next-line no-await-in-loop -- a person field at a time, in key order
    if (person && !(await isTeamMember(tx, String(checked.value)))) {
      return invalid(key, 'Pick a member of this team.');
    }
    values.set(key, checked.value);
  }
  return values;
}

/**
 * Change some of a client record's fields as one version, or nothing. The
 * client row and the record are locked, then the revision is compared, so two
 * saves from one revision cannot both land. Every field that changed gets a
 * row of its old and new value in `record_field_changes`.
 */
export async function updateClientRecord(
  tx: TenantQuery,
  update: RecordUpdate,
): Promise<RecordUpdated> {
  const anchor = await clientAnchorOf(tx, update.recordId, true);
  if (anchor === undefined) return refusing(notFound());
  if (anchor.archived) {
    return refusing(
      refuseCommand(
        'CLIENT_ARCHIVED',
        ['recordId'],
        [
          'This client is archived, so its record reads and does not change.',
          'Send client.unarchive to bring it back first.',
        ],
      ),
    );
  }
  if (update.byAgent && anchor.noAgentEdits) {
    return refusing(
      refuseCommand(
        'CLIENT_NO_AGENT_EDITS',
        ['recordId'],
        ['This client has no agent edits on: a person changes its record.'],
      ),
    );
  }
  if (update.expectedRevision !== anchor.revision) {
    return refusing(
      refuseCommand(
        'VERSION_STALE',
        [`revision=${String(anchor.revision)}`],
        ['Someone saved this record since you opened it. Read it again, then make your change.'],
      ),
    );
  }
  const values = await checkedValues(tx, anchor.typeId, update.fields);
  if (!(values instanceof Map)) return values;
  return await writeChanges(tx, update, anchor, values);
}

/** The checked values written as one version, and each changed field's old and new value kept. */
async function writeChanges(
  tx: TenantQuery,
  update: RecordUpdate,
  anchor: ClientAnchor,
  values: ReadonlyMap<string, unknown>,
): Promise<RecordUpdated> {
  const set: Record<string, unknown> = {};
  const clear: string[] = [];
  for (const [key, value] of values) {
    if (value === null) clear.push(key);
    else set[key] = value;
  }
  const written = await writeRecordData(
    tx,
    update.recordId,
    'data = (data || $3::text::jsonb) - $4::text[]',
    [JSON.stringify(set), clear],
  );
  if (written === undefined) return refusing(notFound());
  const changed = written.changed.map((key) => ({
    key,
    from: anchor.data[key] ?? null,
    to: values.get(key) ?? null,
  }));
  for (const change of changed) {
    // oxlint-disable-next-line no-await-in-loop -- one row per changed field, in one transaction
    await tx.query(
      `insert into public.record_field_changes
         (business_id, record_id, field_key, old_value, new_value, revision, actor_id, operation_id)
       values ($1, $2::uuid, $3, $4::text::jsonb, $5::text::jsonb, $6, $7, $8)`,
      [
        tx.businessId,
        update.recordId,
        change.key,
        change.from === null ? null : JSON.stringify(change.from),
        change.to === null ? null : JSON.stringify(change.to),
        written.revision,
        update.actorId,
        update.operationId,
      ],
    );
  }
  return { ok: true, revision: written.revision, changed };
}
