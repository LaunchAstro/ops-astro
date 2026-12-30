// SPDX-License-Identifier: AGPL-3.0-only
//
// The open address that gives a published form (#4208): to a website on the form's own list and
// to nobody else, with one refusal for everything; nothing in it but what a visitor sees; no
// cookie either way; and mounted by the live app's own start only with its setting.

import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { givePass, PASS_MS, readPass } from '../../apps/api/open-form-pass.ts';
import type { OpenForm } from '../../packages/core-wire/src/index.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import {
  addressOf,
  ask,
  bravo,
  closeFormsApi,
  fixture,
  given,
  handler,
  HOST,
  mountOpen,
  open,
  openForms,
  openFormsApi,
  putForm,
  setState,
  SITE,
} from './open-forms-world.ts';
import { authorised, tokenFor } from './fixture.ts';

const serverUrl = databaseUrlFromEnvironment();
const live = it.skipIf(serverUrl === undefined);

beforeAll(async () => {
  if (serverUrl !== undefined) await openFormsApi('openforms');
}, 120_000);
afterAll(async () => {
  if (serverUrl !== undefined) await closeFormsApi();
});

const REFUSED = [404, '{"code":"FORM_NOT_FOUND"}', null, null];
const told = async (answer: Response) => [
  answer.status,
  await answer.text(),
  answer.headers.get('access-control-allow-origin'),
  answer.headers.get('access-control-allow-credentials'),
];

live('a listed website gets the form and a pass, and nothing but what a visitor sees', async () => {
  const key = await putForm();
  const answer = await ask(key);
  expect(answer.status).toBe(200);
  expect(answer.headers.get('access-control-allow-origin')).toBe(SITE);
  expect(answer.headers.get('vary')).toBe('Origin');
  const text = await answer.text();
  const form = JSON.parse(text) as OpenForm;
  expect(Object.keys(form).toSorted()).toStrictEqual([
    'contact',
    'fields',
    'notice',
    'pass',
    'thanks',
    'waitMs',
  ]);
  expect(form.fields.map((one) => one.key)).toStrictEqual([
    'name',
    'email',
    'phone',
    'team_size',
    'message',
  ]);
  expect(form.fields.find((one) => one.key === 'team_size')).toStrictEqual({
    key: 'team_size',
    label: 'How many people work there?',
    kind: 'choice',
    required: true,
    choices: ['1 to 4', '5 to 19'],
  });
  // No id of a person or a row, not the websites, and not which question is private.
  expect(text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/u);
  expect(text).not.toContain('private');
  expect(text).not.toContain('websites');
});

live('every other website, and a call that names none, get the one refusal', async () => {
  const key = await putForm();
  for (const origin of [
    'https://other.example',
    'http://studio.example',
    'https://studio.example:8443',
    'https://www.studio.example',
    'https://studio.example.other.example',
    'https://STUDIO.example',
    'null',
    '*',
    null,
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one website after another
    expect(await told(await ask(key, origin)), String(origin)).toStrictEqual(REFUSED);
  }
});

live('a draft, a closed form, none at all and another business’s are one answer', async () => {
  const theirs = await putForm({}, { business: bravo });
  const keys = [
    await putForm({}, { state: 'draft' }),
    await putForm({}, { state: 'closed' }),
    'embed-nobody-made-this',
    'made-up-contact',
    'embed-%00',
    theirs,
  ];
  for (const key of keys) {
    // oxlint-disable-next-line no-await-in-loop -- one form after another
    expect(await told(await ask(key)), key).toStrictEqual(REFUSED);
  }
  // It is a form all the same, in its own business.
  expect((await ask(theirs, SITE, {}, 'bravo')).status).toBe(200);
  expect(await told(await ask(theirs, SITE, {}, 'nobody'))).toStrictEqual(REFUSED);
});

live('no cookie is read or set: a signed-in person gets what anybody gets', async () => {
  const key = await putForm();
  const token = await tokenFor(fixture.member.presented.subject);
  const signedIn = { cookie: `session=${token}`, ...authorised(token) };
  const serve = handler();
  const from = async (headers: Record<string, string>) =>
    await serve(
      new Request(`https://${HOST}${addressOf(key)}`, {
        headers: { host: HOST, origin: SITE, ...headers },
      }),
    );
  const [anybody, person] = [await from({}), await from(signedIn)];
  for (const answer of [anybody, person]) {
    expect(answer.status).toBe(200);
    expect(answer.headers.get('set-cookie')).toBeNull();
    expect(answer.headers.get('access-control-allow-credentials')).toBeNull();
    expect(answer.headers.get('access-control-allow-origin')).toBe(SITE);
    expect(answer.headers.get('cache-control')).toContain('no-store');
  }
  const { pass: _one, ...first } = (await anybody.json()) as OpenForm;
  const { pass: _other, ...second } = (await person.json()) as OpenForm;
  expect(second).toStrictEqual(first);
});

live('a form closed on screen is gone within a minute, from a copy that held it', async () => {
  const key = await putForm();
  mountOpen();
  expect((await ask(key)).status).toBe(200);
  await setState(key, 'closed');
  open.now += 59_000;
  expect((await ask(key)).status).toBe(200);
  open.now += 1000;
  expect(await told(await ask(key))).toStrictEqual(REFUSED);
});

const answerOf = async (serve: ReturnType<typeof handler>, path: string) =>
  await serve(new Request(`https://${HOST}${path}`, { headers: { host: HOST, origin: SITE } }));

live('without its setting the live app answers as for any address that doesn’t exist', async () => {
  const key = await putForm();
  const off = handler({});
  const nowhere = await answerOf(off, '/api/nothing-is-here/at/all');
  expect(await told(await answerOf(off, addressOf(key)))).toStrictEqual(await told(nowhere));
  expect((await answerOf(handler(), addressOf(key))).status).toBe(200);
  expect(() => handler({ OPEN_FORMS_KEY: 'c2hvcnQ=' })).toThrow('OPEN_FORMS_KEY');
});

live('two answers carry two passes, each good for this form', async () => {
  const key = await putForm();
  const [one, two] = [await given(key), await given(key)];
  expect(one.pass).not.toBe(two.pass);
  const read = readPass(openForms, one.pass, { business: 'alpha', form: key }, open.now);
  expect(read).toMatchObject({ ok: true, pass: { business: 'alpha', form: key, version: 1 } });
});

const now = 1_800_000_000_000;
const to = { business: 'alpha', form: 'embed-one', version: 3 };
const check = (sent: string, asked: { business: string; form: string } = to, at = now) => {
  const read = readPass(openForms, sent, asked, at);
  return read.ok ? 'good' : read.code;
};

it('a pass that was changed, is too old, or belongs to another form is refused', () => {
  const pass = givePass(openForms, to, now);
  expect(check(pass)).toBe('good');
  expect(check(pass, to, now + PASS_MS)).toBe('good');
  expect(check(pass, to, now + PASS_MS + 1)).toBe('PASS_OLD');
  expect(check(pass, to, now - 1)).toBe('PASS_OLD');
  expect(check(pass, { ...to, form: 'embed-two' })).toBe('PASS_BAD');
  expect(check(pass, { ...to, business: 'bravo' })).toBe('PASS_BAD');
  for (const changed of [
    pass.replace('.3.', '.4.'),
    pass.replace(String(now), String(now + 1)),
    `${pass}A`,
    pass.slice(0, -1),
    `x${pass}`,
    '',
  ]) {
    expect(check(changed), changed).toBe('PASS_BAD');
  }
  expect(check(givePass({ key: randomBytes(32) }, to, now))).toBe('PASS_BAD');
});
