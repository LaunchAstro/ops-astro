// SPDX-License-Identifier: AGPL-3.0-only
import { randomUUID } from 'node:crypto';
import {
  FORM_GROUPS,
  FORM_PREFIX_SEEDS,
  FORM_SEEDS,
  FORM_UPDATES,
} from './restricted-calls-forms.ts';

/** The migration that has each reference checked before it can be opened (#4004). */
const FILE_SCANS = '20261229102000';
/** Its three roles without a login: the scan's path, the reopening's, and what the scanner joins. */
export const FILE_SCAN_ROLES: readonly string[] = [
  'ops_astro_reopen_path',
  'ops_astro_scan_path',
  'ops_astro_scanner',
];

export const CLIENT_REFERENCE_GROUPS: readonly (readonly [string, string])[] = [
  // #4004: a scan is made by a trigger and judged by the scanner's own functions; the
  // application reads it, and the scanner's health, the switch and each reopening's receipt.
  ['s', 'file_scans ops.file_scanner ops.file_uploads ops.file_scan_reopenings'],
  ['sid', 'client_references'],
  ['si', 'client_reference_copies'],
  // #3342: a message from a form outside the app, added and read, never changed.
  ['si', 'enquiries'],
  ...FORM_GROUPS,
];

export const CLIENT_REFERENCE_UPDATES: readonly {
  readonly table: string;
  readonly from: string;
  readonly columns: readonly string[];
}[] = [
  {
    table: 'public.client_reference_copies',
    from: '20261215002538',
    columns: ['reference_id', 'copied_at'],
  },
  ...FORM_UPDATES,
  {
    table: 'public.client_references',
    from: '20261214070200',
    columns: [
      'upload_id',
      'kind',
      'direction',
      'current_fit',
      'likes',
      'dislikes',
      'desired_changes',
      'status',
      'scan_engine',
      'scanned_at',
      'updated_at',
    ],
  },
  // #4004: the reason of a refusal, which the guard lets it empty and never write.
  { table: 'public.client_references', from: FILE_SCANS, columns: ['refusal'] },
  {
    table: 'public.file_scans',
    from: FILE_SCANS,
    columns: ['object_removed_at', 'audited_at', 'found_changed_at'],
  },
  {
    table: 'ops.file_scan_reopenings',
    from: FILE_SCANS,
    columns: ['was_audited_at', 'audited_at'],
  },
  {
    table: 'ops.file_scanner',
    from: FILE_SCANS,
    columns: ['silence_told_at', 'signatures_told_at'],
  },
];

const STATE = ['status', 'refusal', 'scan_engine', 'scanned_at'];
const held = (role: string, act: string, table: string, columns: readonly string[]) =>
  columns.map((column) => ({ from: FILE_SCANS, line: `${role} ${act} ${table}.${column}` }));

/** #4004: what the two path roles hold by column; `file-scan-roles-hosted` proves their whole. */
export const CLIENT_REFERENCE_GRANTS: readonly { readonly from: string; readonly line: string }[] =
  [
    ...held('ops_astro_scan_path', 'UPDATE', 'public.client_references', [...STATE, 'updated_at']),
    ...held('ops_astro_scan_path', 'SELECT', 'public.client_reference_copies', [
      'business_id',
      'client_id',
      'reference_id',
      'copied_at',
    ]),
    ...held('ops_astro_scan_path', 'UPDATE', 'public.client_reference_copies', ['copied_at']),
    ...held('ops_astro_reopen_path', 'SELECT', 'public.client_references', [
      'business_id',
      'id',
      ...STATE,
    ]),
    ...held('ops_astro_reopen_path', 'UPDATE', 'public.client_references', STATE),
    ...held('ops_astro_reopen_path', 'UPDATE', 'public.file_scans', [
      'state',
      'claim',
      'claimed_at',
      'next_at',
      'attempts',
      'absences',
      'refusal',
      'engine',
      'signatures_at',
      'seen_bytes',
      'seen_digest',
      'seen_tag',
      'landed_at',
      'object_removed_at',
      'audited_at',
      'waiting_since',
      'found_changed_at',
    ]),
  ];

export const CLIENT_REFERENCE_SEEDS: Readonly<Record<string, string>> = {
  ...FORM_SEEDS,
  'public.enquiries': `insert into public.enquiries (business_id,client_id,matched_by,form_key,delivery_id,enquiry_id,sent_at,name,email,email_normal,how_heard,message,source) select $1,id,'new','made-up','d_' || gen_random_uuid(),'e_1','2026-01-01T00:00:00Z'::timestamptz,'Made Up','a@example.invalid','a@example.invalid','Other','Hello.','direct' from public.clients where business_id=$1 order by id limit 1 returning 1`,
  'public.client_reference_copies': `insert into public.client_reference_copies (business_id,voice_source_id,client_id,reference_id,manifest_digest,source_uploaded_at) select $1,gen_random_uuid(),id,gen_random_uuid(),'sha256:' || repeat('0',64),'2026-01-01T00:00:00Z'::timestamptz from public.clients where business_id=$1 order by id limit 1 returning 1`,
  'public.client_references': `with identity as (
       select gen_random_uuid() as id, gen_random_uuid() as object_id),
     client as (select id from public.clients where business_id = $1 order by id limit 1),
     uploader as (select id, person_id from public.actors
       where business_id = $1 and person_id is not null order by id limit 1)
     insert into public.client_references
       (business_id, id, client_id, uploaded_by_person_id, uploaded_by_actor_id,
        original_name, declared_type, declared_bytes, declared_digest, object_id,
        object_key, part_bytes)
     select $1, identity.id, client.id, uploader.person_id, uploader.id,
            'reference.txt', 'text/plain', 4, 'sha256:' || repeat('0', 64), identity.object_id,
            $1::text || '/' || client.id::text || '/' || identity.id::text || '/' || identity.object_id::text,
            64
       from identity, client, uploader returning 1`,
  // Written with triggers off, so this is a row to be refused and not a scan anybody asked for.
  'public.file_scans': `insert into public.file_scans (business_id, reference_id, object_key, bytes, digest)
     select business_id, id, object_key, declared_bytes, declared_digest
       from public.client_references where business_id = $1 order by id limit 1 returning 1`,
  'ops.file_scan_reopenings': `insert into ops.file_scan_reopenings
       (business_id, reference_id, scan_id, reason, was_state, was_landed_at)
     select $1, gen_random_uuid(), gen_random_uuid(), 'restricted calls seed', 'clean', now()
     returning 1`,
};

export const CLIENT_REFERENCE_PREFIX_SEEDS: Readonly<
  Record<string, Readonly<Record<string, unknown>>>
> = {
  ...FORM_PREFIX_SEEDS,
  'public.enquiries': {
    client_id: randomUUID(),
    matched_by: 'new',
    form_key: 'made-up',
    delivery_id: `d_${randomUUID()}`,
    enquiry_id: 'e_1',
    sent_at: '2026-01-01T00:00:00Z',
    name: 'Made Up',
    email: 'a@example.invalid',
    email_normal: 'a@example.invalid',
    how_heard: 'Other',
    message: 'Hello.',
    source: 'direct',
  },
  'public.client_reference_copies': {
    voice_source_id: randomUUID(),
    client_id: randomUUID(),
    reference_id: randomUUID(),
    manifest_digest: `sha256:${'0'.repeat(64)}`,
    source_uploaded_at: '2026-01-01T00:00:00Z',
  },
  'public.client_references': {
    client_id: randomUUID(),
    uploaded_by_person_id: randomUUID(),
    uploaded_by_actor_id: randomUUID(),
    original_name: 'reference.txt',
    declared_type: 'text/plain',
    declared_bytes: 4,
    declared_digest: `sha256:${'0'.repeat(64)}`,
    object_id: randomUUID(),
    object_key: '',
    part_bytes: 64,
  },
  'public.file_scans': {
    reference_id: randomUUID(),
    object_key: 'made-up-key',
    bytes: 4,
    digest: `sha256:${'0'.repeat(64)}`,
  },
  'ops.file_scan_reopenings': {
    reference_id: randomUUID(),
    scan_id: randomUUID(),
    reopened_by: 'an operator',
    reason: 'restricted calls seed',
    was_state: 'clean',
    was_landed_at: '2026-01-01T00:00:00Z',
  },
};

/** The prefix harness replaces both ids; the key must describe those replacement ids. */
export function clientReferencePrefixJson(
  table: string,
  seed: Readonly<Record<string, unknown>>,
  business: string,
): string {
  const id = randomUUID();
  const row = { ...seed, business_id: business, id };
  return JSON.stringify(
    table === 'public.client_references'
      ? { ...row, object_key: [business, seed['client_id'], id, seed['object_id']].join('/') }
      : row,
  );
}
