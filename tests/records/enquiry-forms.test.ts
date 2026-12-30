// SPDX-License-Identifier: AGPL-3.0-only
//
// Forms made in the app for a website (#4204), through the envelope against a real database:
// made, changed, published, closed and opened again; a publish that lacks something and a stale
// save, each refused with nothing written; and what the database itself refuses.

import { afterAll, beforeAll, expect, it } from 'vitest';
import { isCommandRefusal } from '../../packages/core-commands/src/commands/refusal.ts';
import { WHOLE_FORM } from '../acceptance/form-recipes.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import {
  closeFormsWorld,
  detail,
  formOf,
  make,
  openFormsWorld,
  publish,
  published,
  refusedWhole,
  run,
  save,
  tried,
  w,
  type Body,
} from './enquiry-forms-world.ts';

const serverUrl = databaseUrlFromEnvironment();
const live = it.skipIf(serverUrl === undefined);

beforeAll(async () => {
  if (serverUrl !== undefined) await openFormsWorld('forms');
}, 180_000);
afterAll(closeFormsWorld);

live(
  'is made, published, changed and published again, and the first version reads as it was',
  async () => {
    const formId = await make('Contact us, today!');
    const draft = await formOf(formId);
    expect(draft).toMatchObject({ state: 'draft', revision: 1, unpublished: true, versions: [] });
    expect(draft.key).toMatch(/^embed-contact-us-today-[0-9a-f]{8}$/u);
    expect(draft.missing).toContain('websites');

    expect(detail(await run(w.ada, save(formId, 1)))).toMatchObject({ missing: [] });
    expect(detail(await run(w.ada, publish(formId, 2)))).toMatchObject({ number: 1 });
    const [first] = (await formOf(formId)).versions;
    expect(first?.content).toEqual(WHOLE_FORM);

    detail(await run(w.ada, save(formId, 2, { thanks: 'Changed.' }, 'Renamed')));
    const between = await formOf(formId);
    expect(between).toMatchObject({ state: 'published', unpublished: true, name: 'Renamed' });
    expect([...between.versions]).toStrictEqual([first]);

    expect(detail(await run(w.ada, publish(formId, 3)))).toMatchObject({ number: 2 });
    const after = await formOf(formId);
    expect(after.unpublished).toBe(false);
    expect(after.versions.map((one) => [one.number, one.name, one.content.thanks])).toStrictEqual([
      [2, 'Renamed', 'Changed.'],
      [1, 'Contact us', 'Thank you.'],
    ]);
    expect(after.versions[1]).toStrictEqual(first);
  },
);

live(
  'is closed and opened again with the version it had, and no other state is turned',
  async () => {
    const formId = await published();
    const refusal = async (command: string) => await refusedWhole(w.ada, { command, formId });
    expect(await refusal('form.reopen')).toMatchObject({ names: ['state=published'] });
    detail(await run(w.ada, { command: 'form.close', formId }));
    expect(await refusal('form.close')).toMatchObject({
      code: 'TRANSITION_NOT_PERMITTED',
      names: ['state=closed'],
    });
    expect(await refusedWhole(w.ada, publish(formId, 2))).toMatchObject({
      names: ['state=closed'],
    });
    detail(await run(w.ada, { command: 'form.reopen', formId }));
    const form = await formOf(formId);
    expect([form.state, form.revision, form.versions.length]).toStrictEqual(['published', 2, 1]);
    const draft = await make();
    expect(await refusedWhole(w.ada, { command: 'form.close', formId: draft })).toMatchObject({
      names: ['state=draft'],
    });
  },
);

live.each([
  ['a part of the notice', { notice: { ...WHOLE_FORM.notice, overseas: '' } }, 'notice.overseas'],
  ['the policy link', { notice: { ...WHOLE_FORM.notice, policyUrl: '' } }, 'notice.policyUrl'],
  ['another contact', { contact: '' }, 'contact'],
  ['words of thanks', { thanks: '  ' }, 'thanks'],
  ['a website', { websites: [] }, 'websites'],
])('is not published without %s, and the reason names it', async (_, change, field) => {
  const formId = await make();
  expect(detail(await run(w.ada, save(formId, 1, change)))).toMatchObject({ missing: [field] });
  expect(await refusedWhole(w.ada, publish(formId, 2))).toStrictEqual({
    code: 'TRANSITION_NOT_PERMITTED',
    names: [field],
  });
});

live(
  'tells the later of two people, one after the other and both at once, and keeps the first',
  async () => {
    const formId = await make();
    detail(await run(w.ada, save(formId, 1, { thanks: 'Ada’s.' })));
    const stale = { code: 'VERSION_STALE', names: ['revision=2'] };
    expect(await refusedWhole(w.noah, save(formId, 1, { thanks: 'Noah’s.' }))).toStrictEqual(stale);
    expect(await refusedWhole(w.noah, publish(formId, 1))).toStrictEqual(stale);
    expect((await formOf(formId)).draft.thanks).toBe('Ada’s.');

    const both = await Promise.all([
      run(w.ada, save(formId, 2, { thanks: 'One.' })),
      run(w.noah, save(formId, 2, { thanks: 'Two.' })),
    ]);
    expect(both.map((answer) => isCommandRefusal(answer)).toSorted()).toStrictEqual([false, true]);
    const twice = await Promise.all([
      run(w.ada, publish(formId, 3)),
      run(w.noah, publish(formId, 3)),
    ]);
    expect(twice.map((answer) => isCommandRefusal(answer)).toSorted()).toStrictEqual([false, true]);
    expect((await formOf(formId)).versions).toHaveLength(1);
  },
);

live('leaves each change in the audit record, naming the form and the person', async () => {
  const formId = await published();
  detail(await run(w.noah, { command: 'form.close', formId }));
  detail(await run(w.ada, { command: 'form.reopen', formId }));
  const events = await w.db.admin.execute<{ readonly command: string; readonly actor: string }>(
    `select command, actor_id as actor from public.audit_events
      where business_id = $1 and subject_record_id = $2 and outcome = 'applied'`,
    [w.alpha, formId],
  );
  expect(events.map((one) => one.command).toSorted()).toStrictEqual([
    'form.close',
    'form.create',
    'form.publish',
    'form.reopen',
    'form.save_draft',
  ]);
  expect(events.find((one) => one.command === 'form.close')?.actor).toBe(w.noah.actorId);
});

live(
  'a published version changed or removed, and a form removed or given another key',
  async () => {
    const formId = await published();
    for (const statement of [
      "update public.enquiry_form_versions set name = 'Changed' where form_id = $1",
      'delete from public.enquiry_form_versions where form_id = $1',
      'delete from public.enquiry_forms where id = $1',
      "update public.enquiry_forms set form_key = 'embed-other' where id = $1",
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- one statement after another
      expect(await tried(statement, [formId]), statement).toMatch(/permission denied/u);
    }
  },
);

live(
  'a version without its contact, or for a website that is not an exact https address',
  async () => {
    const formId = await published();
    const version = async (change: Body) =>
      await tried(
        `insert into public.enquiry_form_versions
         (business_id, form_id, form_key, number, name, content, published_by_actor_id)
       select business_id, id, form_key, 9, name, $2::text::jsonb, created_by_actor_id
         from public.enquiry_forms where id = $1`,
        [formId, JSON.stringify({ ...WHOLE_FORM, ...change })],
      );
    for (const change of [
      { contact: '' },
      { notice: {} },
      { websites: [] },
      { websites: ['https://studio.example', '*'] },
      { websites: ['http://studio.example'] },
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- one statement after another
      expect(await version(change), JSON.stringify(change)).toBe('enquiry_form_versions_complete');
    }
  },
);
