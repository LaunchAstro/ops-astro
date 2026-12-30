// SPDX-License-Identifier: AGPL-3.0-only
//
// #4204: the four tables of the forms made in the app, spread into the client references' lists.
// A form is changed by column and never removed, a version is written once, and the two counts of
// the open way are added, counted and swept.
import { randomUUID } from 'node:crypto';

const FROM = '20261229111000';

export const FORM_GROUPS: readonly (readonly [string, string])[] = [
  ['si', 'enquiry_forms'],
  ['si', 'enquiry_form_versions'],
  ['sid', 'enquiry_form_callers'],
  ['sid', 'enquiry_form_passes'],
];

export const FORM_UPDATES: readonly {
  readonly table: string;
  readonly from: string;
  readonly columns: readonly string[];
}[] = [
  {
    table: 'public.enquiry_forms',
    from: FROM,
    columns: [
      'name',
      'state',
      'content',
      'revision',
      'published_revision',
      'alerted_at',
      'updated_by_actor_id',
      'updated_at',
    ],
  },
  { table: 'public.enquiry_form_passes', from: FROM, columns: ['taken'] },
];

const CONTENT = JSON.stringify({
  notice: { policyUrl: 'https://studio.example/privacy' },
  questions: [],
  websites: ['https://studio.example'],
  contact: 'hello@example.com',
});
const MARK = 'a'.repeat(64);
const FORM = `insert into public.enquiry_forms
     (business_id, form_key, name, content, created_by_actor_id, updated_by_actor_id)
   select business_id, 'embed-' || substr(md5(random()::text), 1, 12), 'Made up', '${CONTENT}'::jsonb, id, id
     from public.actors where business_id = $1 order by id limit 1`;

export const FORM_SEEDS: Readonly<Record<string, string>> = {
  'public.enquiry_forms': `${FORM} returning 1`,
  'public.enquiry_form_versions': `with form as (${FORM} returning *)
     insert into public.enquiry_form_versions
       (business_id, form_id, form_key, number, name, content, published_by_actor_id)
     select business_id, id, form_key, 1, name, content, created_by_actor_id from form returning 1`,
  'public.enquiry_form_callers': `insert into public.enquiry_form_callers (business_id, caller_mark)
     values ($1, '${MARK}') returning 1`,
  'public.enquiry_form_passes': `insert into public.enquiry_form_passes (business_id, pass_mark)
     values ($1, '${MARK}') returning 1`,
};

export const FORM_PREFIX_SEEDS: Readonly<Record<string, Readonly<Record<string, unknown>>>> = {
  'public.enquiry_forms': {
    form_key: 'embed-made-up',
    name: 'Made up',
    content: JSON.parse(CONTENT) as unknown,
    created_by_actor_id: randomUUID(),
    updated_by_actor_id: randomUUID(),
  },
  'public.enquiry_form_versions': {
    form_id: randomUUID(),
    form_key: 'embed-made-up',
    number: 1,
    name: 'Made up',
    content: JSON.parse(CONTENT) as unknown,
    published_by_actor_id: randomUUID(),
  },
  'public.enquiry_form_callers': { caller_mark: MARK },
  'public.enquiry_form_passes': { pass_mark: MARK },
};
