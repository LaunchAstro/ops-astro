// SPDX-License-Identifier: AGPL-3.0-only
//
// The open address of a form made in the app, `GET /api/forms/<business>/<form>` (#4151, #4208):
// a published form with a pass, for the script on a website. Mounted only with its setting, with
// no sign-in: no cookie is read or set, so a signed-in person gets what anybody gets.
//
// **A browser is told yes only for a website on that form's own list.** The answer names the
// caller's own address and never all of them, and never allows cookies. That keeps other
// websites out; it doesn't stop a program that makes its address up, and nothing rests on it.
//
// **One refusal for everything.** A draft, a closed form, one that doesn't exist, another
// business's, a website that isn't listed and a call that names none are told apart by nobody.
//
// A form's text is held in memory for a minute, so that a busy page doesn't ask the database each
// time and a form closed on screen is gone within that minute. The pass is made for each answer,
// and no cache on the way may keep one (`composeApi` marks everything under `/api` `no-store`).

import type { Context, Hono } from 'hono';
import {
  isBusinessId,
  OPEN_FORM_PREFIX,
  publishedForm,
  type Database,
  type FormContent,
  type PublishedForm,
} from '../../packages/core-records/src/index.ts';
import type { OpenForm, OpenFormField } from '../../packages/core-wire/src/index.ts';
import { givePass, type OpenForms } from './open-form-pass.ts';

export const OPEN_FORM_PATH = '/api/forms/:business/:form';

/** The shortest time from a form given out to its message (#4211). */
export const SHORTEST_MS = 3000;

const HELD_MS = 60_000;
/** The most forms held at once, so that made-up names can't fill the memory. */
const HELD_MOST = 500;
const BUSINESS_KEY = /^[a-z0-9][a-z0-9-]{0,62}$/u;
const FORM_KEY = /^[a-z0-9][a-z0-9-]{0,63}$/u;

export interface OpenFormsOptions extends OpenForms {
  readonly resolveBusiness: (key: string) => Promise<string | undefined>;
  /** The clock, in milliseconds; a test moves it. */
  readonly now?: () => number;
}

/** Published forms by address, each read again a minute after its last read began. */
export function heldForms(
  database: Database,
  options: Pick<OpenFormsOptions, 'resolveBusiness'>,
  now: () => number,
): (business: string, form: string) => Promise<PublishedForm | undefined> {
  const held = new Map<
    string,
    { readonly at: number; readonly form: Promise<PublishedForm | undefined> }
  >();
  const load = async (business: string, form: string): Promise<PublishedForm | undefined> => {
    const id = await options.resolveBusiness(business);
    if (id === undefined || !isBusinessId(id)) return undefined;
    return await database.withBusiness(id, async (tx) => await publishedForm(tx, form));
  };
  return async (business, form): Promise<PublishedForm | undefined> => {
    if (!BUSINESS_KEY.test(business) || !FORM_KEY.test(form)) return undefined;
    if (!form.startsWith(OPEN_FORM_PREFIX)) return undefined;
    const name = `${business}/${form}`;
    const found = held.get(name);
    if (found !== undefined && now() - found.at < HELD_MS) return await found.form;
    const reading = { at: now(), form: load(business, form) };
    held.delete(name);
    held.set(name, reading);
    // A map keeps its order, so the first is the one read longest ago.
    const [oldest] = held.keys();
    if (held.size > HELD_MOST && oldest !== undefined) held.delete(oldest);
    try {
      return await reading.form;
    } catch (error) {
      if (held.get(name) === reading) held.delete(name);
      throw error;
    }
  };
}

const field = (
  key: string,
  label: string,
  kind: OpenFormField['kind'],
  required = true,
): OpenFormField => ({ key, label, kind, required, choices: [] });

const EXTRAS = [
  ['phone', 'Phone', 'phone'],
  ['business', 'Business name', 'short'],
  ['interest', 'What are you interested in?', 'short'],
] as const;

/** The form's questions in the order a visitor meets them; which are private stays here. */
export function fieldsOf(content: FormContent): readonly OpenFormField[] {
  return [
    field('name', 'Name', 'short'),
    field('email', 'Email', 'email'),
    ...EXTRAS.filter(([key]) => content.extras[key] !== 'off').map(([key, label, kind]) =>
      field(key, label, kind, content.extras[key] === 'required'),
    ),
    ...content.questions.map(({ key, label, kind, required, choices }) => ({
      key,
      label,
      kind,
      required,
      choices,
    })),
    field('message', 'Message', 'long'),
  ];
}

/** The one refusal, whatever is wrong. */
export const noSuchForm = (context: Context): Response =>
  context.json({ code: 'FORM_NOT_FOUND' }, 404);

/** Let the caller's own page read this answer, and no other's, with no cookie either way. */
export function allowWebsite(context: Context, website: string): void {
  context.header('access-control-allow-origin', website);
  context.header('vary', 'Origin');
}

/** The caller's website, when it is on the form's own list exactly as its browser names it. */
export function listedWebsite(context: Context, content: FormContent): string | undefined {
  const origin = context.req.header('origin');
  return origin !== undefined && content.websites.includes(origin) ? origin : undefined;
}

/** Mount the address on `server`, the way `composeApi` does. */
export function mountOpenForms(server: Hono, database: Database, options: OpenFormsOptions): void {
  const now = options.now ?? Date.now;
  const read = heldForms(database, options, now);
  server.get(OPEN_FORM_PATH, async (context) => {
    try {
      const { business = '', form = '' } = context.req.param();
      const found = await read(business, form);
      if (found === undefined) return noSuchForm(context);
      const website = listedWebsite(context, found.content);
      if (website === undefined) return noSuchForm(context);
      allowWebsite(context, website);
      const { notice, contact, thanks } = found.content;
      return context.json({
        fields: fieldsOf(found.content),
        notice,
        contact,
        thanks,
        pass: givePass(options, { business, form, version: found.number }, now()),
        waitMs: SHORTEST_MS,
      } satisfies OpenForm);
    } catch {
      return context.json({ code: 'FORM_FAULT' }, 503);
    }
  });
}
