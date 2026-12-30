// SPDX-License-Identifier: AGPL-3.0-only
import { randomUUID } from 'node:crypto';

export const CLIENT_REFERENCE_GROUPS: readonly (readonly [string, string])[] = [
  ['sid', 'client_references'],
  ['si', 'client_reference_copies'],
  // #3342: a message from a form outside the app, added and read, never changed.
  ['si', 'enquiries'],
];

export const CLIENT_REFERENCE_UPDATES = [
  {
    table: 'public.client_reference_copies',
    from: '20261215002538',
    columns: ['reference_id', 'copied_at'],
  },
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
] as const;

export const CLIENT_REFERENCE_SEEDS: Readonly<Record<string, string>> = {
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
};

export const CLIENT_REFERENCE_PREFIX_SEEDS: Readonly<
  Record<string, Readonly<Record<string, unknown>>>
> = {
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
