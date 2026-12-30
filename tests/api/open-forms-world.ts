// SPDX-License-Identifier: AGPL-3.0-only
//
// The open addresses' helpers (#4208, #4211): one database with two businesses, forms put into it
// as publishing leaves them, the two addresses mounted the way `composeApi` does, with a clock a
// case can move, and the hosted function itself, as the live app starts. Every name is made up.

import { randomBytes } from 'node:crypto';
import { Hono } from 'hono';
import { createFunctionHandler } from '../../apps/api/function.ts';
import type { OpenForms } from '../../apps/api/open-form-pass.ts';
import { mountOpenForms } from '../../apps/api/open-forms.ts';
import type { FormContent, OpenForm } from '../../packages/core-wire/src/index.ts';
import { WHOLE_FORM } from '../acceptance/form-recipes.ts';
import { installSpine } from '../commands/fixture.ts';
import { Client, loginIn } from '../db/backup-identity.fixture.ts';
import { insertBusiness } from '../identity/fixture.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import {
  BUSINESS_KEY,
  createApiFixture,
  createBusinessResolver,
  ISSUER,
  type ApiFixture,
} from './fixture.ts';

export const HOST = 'ops.example.test';
export const SITE = 'https://studio.example';
export const KEY: Buffer = randomBytes(32);
export const openForms: OpenForms = { key: KEY };

export let fixture: ApiFixture;
export let bravo: string;
let lookup: Awaited<ReturnType<typeof loginIn>> | undefined;

/** The server's clock, in milliseconds; and the app with the addresses alone. */
export const open: { now: number; app: Hono } = { now: Date.now(), app: new Hono() };

export async function openFormsApi(part: string): Promise<void> {
  fixture = await createApiFixture(part);
  bravo = await insertBusiness(fixture.db.app, 'bravo');
  await installSpine(fixture.db.app, bravo);
  lookup = await loginIn(fixture.db, 'ops_astro_lookup', part);
  await fixture.db.admin.execute(
    `insert into public.actors (business_id, id, kind, active)
     select b.id, gen_random_uuid(), 'worker', true from public.businesses b
      where not exists (select 1 from public.actors a
                         where a.business_id = b.id and a.kind = 'worker' and a.active)`,
  );
  mountOpen();
}

/** The addresses mounted afresh, with nothing held in memory: another copy of the app. */
export function mountOpen(): Hono {
  open.app = new Hono();
  mountOpenForms(open.app, fixture.db.app, {
    ...openForms,
    resolveBusiness: createBusinessResolver(fixture.db.admin),
    now: () => open.now,
  });
  return open.app;
}

export async function closeFormsApi(): Promise<void> {
  await fixture?.drop();
  if (lookup === undefined) return;
  const cleanup = new Client(databaseUrlFromEnvironment() ?? '');
  await cleanup.query(`drop role if exists "${lookup.name}"`).finally(() => cleanup.end());
}

const SETTING: Readonly<Record<string, string>> = { OPEN_FORMS_KEY: KEY.toString('base64') };

/** The hosted function's handler, with the open forms' setting unless told otherwise. */
export const handler = (
  more: Readonly<Record<string, string>> = SETTING,
): ReturnType<typeof createFunctionHandler> => {
  const id = 'test/open-forms@1';
  return createFunctionHandler({
    ...fixture.environment,
    DELEGATION_CREDENTIAL_KEY_ID: id,
    DELEGATION_CREDENTIAL_KEYS: `${id}:${randomBytes(32).toString('base64url')}`,
    DATABASE_URL: fixture.db.appUrl,
    DATABASE_LOOKUP_URL: lookup?.url,
    GOTRUE_URL: ISSUER,
    SERVED_HOST: HOST,
    ...more,
  });
};

/** A form as publishing leaves it, one version for each content given; its key. */
export async function putForm(
  change: Partial<FormContent> = {},
  put: { readonly state?: string; readonly business?: string } = {},
): Promise<string> {
  const key = `embed-made-up-${randomBytes(4).toString('hex')}`;
  const state = put.state ?? 'published';
  const content = JSON.stringify({ ...WHOLE_FORM, ...change });
  await fixture.db.admin.execute(
    `with maker as (
       select business_id, id from public.actors where business_id = $1 order by id limit 1),
     form as (
       insert into public.enquiry_forms (business_id, form_key, name, state, content,
         published_revision, created_by_actor_id, updated_by_actor_id)
       select business_id, $2, 'Made up', $3, $4::text::jsonb,
              case when $3 = 'draft' then null else 1 end, id, id from maker returning *)
     insert into public.enquiry_form_versions
       (business_id, form_id, form_key, number, name, content, published_by_actor_id)
     select business_id, id, form_key, 1, name, content, created_by_actor_id from form
      where state <> 'draft'`,
    [put.business ?? fixture.business, key, state, content],
  );
  return key;
}

export const setState = async (key: string, state: string): Promise<void> => {
  await fixture.db.admin.execute('update public.enquiry_forms set state = $2 where form_key = $1', [
    key,
    state,
  ]);
};

export const addressOf = (key: string, business: string = BUSINESS_KEY): string =>
  `/api/forms/${business}/${key}`;

export async function ask(
  key: string,
  origin: string | null = SITE,
  more: Readonly<Record<string, string>> = {},
  business?: string,
): Promise<Response> {
  const headers = { ...more, ...(origin === null ? {} : { origin }) };
  return await open.app.request(addressOf(key, business), { headers });
}

/** The form as a listed website gets it, with a pass. */
export async function given(key: string): Promise<OpenForm> {
  const answer = await ask(key);
  if (answer.status !== 200) throw new Error(`refused ${String(answer.status)}`);
  return (await answer.json()) as OpenForm;
}
