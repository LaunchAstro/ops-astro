// SPDX-License-Identifier: AGPL-3.0-only
//
// Whose a form is (#4204): changed by nobody without `settings:manage` on the whole business, no
// other business's to read or change, and never a signed message's.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { FormListResult } from '../../packages/core-wire/src/index.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import {
  closeFormsWorld,
  formOf,
  openFormsWorld,
  publish,
  published,
  read,
  refusedWhole,
  save,
  tried,
  w,
} from './enquiry-forms-world.ts';

const serverUrl = databaseUrlFromEnvironment();
const live = it.skipIf(serverUrl === undefined);

beforeAll(async () => {
  if (serverUrl !== undefined) await openFormsWorld('formsiso');
}, 180_000);
afterAll(closeFormsWorld);

live(
  'is changed by nobody without settings:manage on the whole business, and read with settings:read',
  async () => {
    const formId = await published();
    const writes = [
      { command: 'form.create', name: 'Not mine' },
      save(formId, 2),
      publish(formId, 2),
      { command: 'form.close', formId },
      { command: 'form.reopen', formId },
    ];
    for (const member of [w.taskOnly, w.clientA]) {
      for (const body of writes) {
        // oxlint-disable-next-line no-await-in-loop -- each is judged against the rows before it
        expect(await refusedWhole(member, body), body.command).toMatchObject({
          code: 'SCOPE_NOT_GRANTED',
        });
      }
    }
    const seen = (await read(w.taskOnly, { read: 'form.list' })) as FormListResult;
    expect(seen.forms.map((one) => one.id)).toContain(formId);
    expect(await read(w.clientA, { read: 'form.list' })).toMatchObject({
      code: 'SCOPE_NOT_GRANTED',
    });
  },
);

/** Every change of a form that names it. */
const theirs = (id: string) => [
  save(id, 2),
  publish(id, 2),
  { command: 'form.close', formId: id },
  { command: 'form.reopen', formId: id },
];
/** What bravo's owner is told of a form. */
const got = async (id: string) =>
  await read(w.bravoOwner, { read: 'form.get', formId: id }, w.bravo);

live('is another business’s to nobody: not read, listed, changed or named', async () => {
  const formId = await published();
  const absent = randomUUID();
  const made = theirs(absent);
  for (const [at, body] of theirs(formId).entries()) {
    // oxlint-disable-next-line no-await-in-loop -- each is judged against the rows before it
    const answer = await refusedWhole(w.bravoOwner, body, w.bravo);
    expect(answer, body.command).toStrictEqual({ code: 'NOT_FOUND', names: ['formId'] });
    // oxlint-disable-next-line no-await-in-loop -- the made-up id's own answer
    expect(await refusedWhole(w.bravoOwner, made[at] ?? {}, w.bravo)).toStrictEqual(answer);
  }
  expect(await got(formId)).toMatchObject({ code: 'NOT_FOUND' });
  expect(await got(formId)).toEqual(await got(absent));
  expect(await read(w.bravoOwner, { read: 'form.list' }, w.bravo)).toEqual({
    ok: true,
    forms: [],
  });
  // The tables themselves, under bravo's session.
  const rows = await w.db.app.withBusiness(
    w.bravo,
    async (tx) =>
      await tx.query(
        `select id from public.enquiry_forms union all
         select id from public.enquiry_form_versions`,
      ),
  );
  expect(rows).toHaveLength(0);
});

live(
  'a signed message under an open form’s key, and an open form’s under a signed id',
  async () => {
    const formId = await published();
    const { key, versions } = await formOf(formId);
    const versionId = versions[0]?.id ?? null;
    const client = randomUUID();
    await w.db.admin.execute(
      `insert into public.clients (business_id, id, name, created_by_actor_id)
     values ($1, $2, $3, $4)`,
      [w.alpha, client, `Client ${client}`, w.ada.actorId],
    );
    const file = async (formKey: string, version: string | null, delivery: string) =>
      await tried(
        `insert into public.enquiries
         (business_id, client_id, matched_by, form_key, form_version_id, delivery_id, enquiry_id,
          sent_at, name, email, email_normal, message, source)
       values ($1, $2, 'new', $3, $4::uuid, $5, 'e_1', now(), 'Made Up', 'a@example.invalid',
               'a@example.invalid', 'Hello.', 'direct')`,
        [w.alpha, client, formKey, version, delivery],
      );
    const open = `form:${'0a'.repeat(24)}`;
    expect(await file(key, null, 'd_1')).toBe('enquiries_open_form_marked');
    expect(await file('made-up', versionId, open)).toBe('enquiries_open_form_marked');
    expect(await file(key, versionId, 'd_1')).toBe('enquiries_delivery_id_check');
    expect(await file('made-up', null, open)).toBe('enquiries_delivery_id_check');
    expect(await file('embed-other', versionId, open)).toBe('enquiries_form_version_fkey');
    expect(await file(key, versionId, open)).toBe('taken');
    expect(await file('made-up', null, 'd_1')).toBe('taken');
    expect((await formOf(formId)).lastEnquiryAt).not.toBeNull();
  },
);
