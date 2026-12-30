// SPDX-License-Identifier: AGPL-3.0-only
//
// Forms made in the app and shown on a website (#4151, #4204; migration 20261229111000): the
// form with its draft, and the versions it published. Every statement is filtered by the
// business the session set, on top of the tables' forced row security.
//
// A version is a whole copy of the draft it came from, so what a website shows changes only by
// publishing. What may stand in a draft is judged by the commands (`enquiry-form-shape.ts`).

import { randomBytes } from 'node:crypto';
import type { FormContent, FormState, FormSummary, FormVersionView } from './enquiry-form-types.ts';
import type { TenantQuery } from '../tenancy/database.ts';

/** What every open form's key starts with, and no key of the signed way (#3342) may. */
export const OPEN_FORM_PREFIX = 'embed-';

/** The most forms a list shows. */
export const FORMS_SHOWN = 200;

export interface FormRow {
  readonly id: string;
  readonly key: string;
  readonly name: string;
  readonly state: FormState;
  readonly revision: number;
  readonly publishedRevision: number | null;
  readonly content: FormContent;
}

/** A key a person can read, from the name, and a tail that makes it this form's own. */
function formKeyFor(name: string): string {
  const words = name
    .normalize('NFKD')
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, '-')
    .slice(0, 40)
    .replaceAll(/^-+|-+$/gu, '');
  const tail = randomBytes(4).toString('hex');
  return `${OPEN_FORM_PREFIX}${words === '' ? tail : `${words}-${tail}`}`;
}

const COLUMNS = `id, form_key as key, name, state, revision,
  published_revision as "publishedRevision", content`;

export async function insertForm(
  tx: TenantQuery,
  form: { readonly name: string; readonly content: FormContent; readonly actorId: string },
): Promise<FormRow> {
  const [row] = await tx.query<FormRow>(
    `insert into public.enquiry_forms
       (business_id, form_key, name, content, created_by_actor_id, updated_by_actor_id)
     values ($1, $2, $3, $4::text::jsonb, $5, $5) returning ${COLUMNS}`,
    [tx.businessId, formKeyFor(form.name), form.name, JSON.stringify(form.content), form.actorId],
  );
  if (row === undefined) throw new Error('enquiry-forms: a form was not written');
  return row;
}

/** One form, held to commit so that two changes of it come one after the other. */
export async function holdForm(tx: TenantQuery, formId: string): Promise<FormRow | undefined> {
  const [row] = await tx.query<FormRow>(
    `select ${COLUMNS} from public.enquiry_forms
      where business_id = $1 and id = $2::uuid for update`,
    [tx.businessId, formId],
  );
  return row;
}

/** The held form's next draft. */
export async function saveFormDraft(
  tx: TenantQuery,
  formId: string,
  draft: { readonly name: string; readonly content: FormContent; readonly actorId: string },
): Promise<number> {
  const [row] = await tx.query<{ readonly revision: number }>(
    `update public.enquiry_forms
        set name = $3, content = $4::text::jsonb, revision = revision + 1,
            updated_by_actor_id = $5, updated_at = clock_timestamp()
      where business_id = $1 and id = $2::uuid returning revision`,
    [tx.businessId, formId, draft.name, JSON.stringify(draft.content), draft.actorId],
  );
  if (row === undefined) throw new Error('enquiry-forms: a held form was not saved');
  return row.revision;
}

/** The held form's draft copied into its next version, and the form open. */
export async function publishForm(
  tx: TenantQuery,
  formId: string,
  actorId: string,
): Promise<{ readonly versionId: string; readonly number: number }> {
  const [version] = await tx.query<{ readonly versionId: string; readonly number: number }>(
    `insert into public.enquiry_form_versions
       (business_id, form_id, form_key, number, name, content, published_by_actor_id)
     select f.business_id, f.id, f.form_key,
            1 + coalesce((select max(v.number) from public.enquiry_form_versions v
                           where v.business_id = f.business_id and v.form_id = f.id), 0),
            f.name, f.content, $3::uuid
       from public.enquiry_forms f where f.business_id = $1 and f.id = $2::uuid
     returning id as "versionId", number`,
    [tx.businessId, formId, actorId],
  );
  if (version === undefined) throw new Error('enquiry-forms: a held form was not published');
  await tx.query(
    `update public.enquiry_forms
        set state = 'published', published_revision = revision, updated_by_actor_id = $3,
            updated_at = clock_timestamp()
      where business_id = $1 and id = $2::uuid`,
    [tx.businessId, formId, actorId],
  );
  return version;
}

/** A published form closed, or a closed one opened again with the version it had. */
export async function setFormState(
  tx: TenantQuery,
  formId: string,
  state: 'published' | 'closed',
  actorId: string,
): Promise<void> {
  await tx.query(
    `update public.enquiry_forms
        set state = $3, updated_by_actor_id = $4, updated_at = clock_timestamp()
      where business_id = $1 and id = $2::uuid`,
    [tx.businessId, formId, state, actorId],
  );
}

const SUMMARY = `f.id, f.form_key as key, f.name, f.state, f.revision,
  f.published_revision is distinct from f.revision as unpublished,
  coalesce((select v.content -> 'websites' from public.enquiry_form_versions v
             where v.business_id = f.business_id and v.form_id = f.id
             order by v.number desc limit 1), '[]'::jsonb) as websites,
  (select to_jsonb(max(e.received_at)) #>> '{}' from public.enquiries e
    where e.business_id = f.business_id and e.form_key = f.form_key) as "lastEnquiryAt"`;

/** The business's forms, the newest first. */
export async function listForms(tx: TenantQuery): Promise<readonly FormSummary[]> {
  return await tx.query<FormSummary>(
    `select ${SUMMARY} from public.enquiry_forms f where f.business_id = $1
      order by f.created_at desc, f.id limit $2`,
    [tx.businessId, FORMS_SHOWN],
  );
}

/** One form with its draft and every version it published, the newest first. */
export async function readForm(
  tx: TenantQuery,
  formId: string,
): Promise<
  | (FormSummary & {
      readonly draft: FormContent;
      readonly versions: readonly FormVersionView[];
    })
  | undefined
> {
  const [form] = await tx.query<FormSummary & { readonly draft: FormContent }>(
    `select ${SUMMARY}, f.content as draft from public.enquiry_forms f
      where f.business_id = $1 and f.id = $2::uuid`,
    [tx.businessId, formId],
  );
  if (form === undefined) return undefined;
  const versions = await tx.query<FormVersionView>(
    `select id, number, name, to_jsonb(published_at) #>> '{}' as "publishedAt", content
       from public.enquiry_form_versions
      where business_id = $1 and form_id = $2::uuid order by number desc`,
    [tx.businessId, formId],
  );
  return { ...form, versions };
}

/** A published form as a website may show it: its newest version. */
export interface PublishedForm {
  readonly versionId: string;
  readonly number: number;
  readonly content: FormContent;
}

/** The newest version of an open form by its key; undefined for a draft, a closed one or none. */
export async function publishedForm(
  tx: TenantQuery,
  formKey: string,
): Promise<PublishedForm | undefined> {
  const [row] = await tx.query<PublishedForm>(
    `select v.id as "versionId", v.number, v.content
       from public.enquiry_forms f
       join public.enquiry_form_versions v on v.business_id = f.business_id and v.form_id = f.id
      where f.business_id = $1 and f.form_key = $2 and f.state = 'published'
      order by v.number desc limit 1`,
    [tx.businessId, formKey],
  );
  return row;
}
