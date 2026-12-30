// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// Clients ▸ Forms (#4206): a form made, filled in, published, closed and its snippet copied on
// screen; what still stops it named beside its field; and nothing typed lost to a refusal, an
// answer that never came, or somebody else's save. The server here is a small stand-in that
// keeps one form and its revisions. Every name is made up.

import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import type { FormContent, FormView } from '../../packages/core-wire/src/index.ts';
import { MADE_UP_FORM } from '../visual/made-up-forms.ts';
import { settle } from '../surfaces/mount.tsx';
import { json, open } from './mp-2-1-support.tsx';

afterEach(() => {
  vi.restoreAllMocks();
});

type Body = Record<string, unknown>;
type Answer = (body: Body) => Response | Promise<Response>;
interface Sent {
  readonly name: string;
  readonly body: Body;
}

const BLANK: FormContent = {
  extras: { phone: 'optional', business: 'off', interest: 'off' },
  questions: [],
  notice: { collector: '', purpose: '', sharedWith: '', overseas: '', access: '', policyUrl: '' },
  websites: [],
  contact: '',
  thanks: 'Thank you.',
};
const DRAFT: FormView = {
  ...MADE_UP_FORM,
  state: 'draft',
  revision: 1,
  websites: [],
  lastEnquiryAt: null,
  draft: BLANK,
  versions: [],
};

const applied = (revision: number, detail: Body = {}) =>
  json({ ok: true, recordId: null, revision, detail });

/** One form kept as the server keeps it; `writes` answers a command its own way. */
function server(start: FormView, writes: Readonly<Record<string, Answer>> = {}) {
  const sent: Sent[] = [];
  const kept = { form: start, actions: ['read', 'manage'] };
  const own: Readonly<Record<string, Answer>> = {
    'form.create': () => applied(1, { formId: start.id, key: start.key }),
    'form.save_draft': (body) => {
      const revision = kept.form.revision + 1;
      const change = { name: String(body['name']), draft: body['draft'] as FormContent };
      kept.form = { ...kept.form, ...change, revision, unpublished: true };
      return applied(revision);
    },
    'form.publish': () => {
      const { id, name, draft: content, versions } = kept.form;
      const version = { id, name, content, number: 1, publishedAt: '2026-12-29T00:00:00.000Z' };
      const made = [version, ...versions];
      kept.form = { ...kept.form, state: 'published', unpublished: false, versions: made };
      return applied(kept.form.revision);
    },
    'form.close': () => {
      kept.form = { ...kept.form, state: 'closed' };
      return applied(kept.form.revision);
    },
  };
  const fetch = async (input: unknown, init?: RequestInit): Promise<Response> => {
    const path = String(input instanceof Request ? input.url : input);
    const name = path.split('/').slice(-2).join('.');
    const body = JSON.parse(String(init?.body ?? '{}')) as Body;
    sent.push({ name, body });
    const answer = writes[name] ?? own[name];
    if (answer !== undefined) return await answer(body);
    if (name === 'form.list') return json({ ok: true, forms: [kept.form] });
    if (name === 'form.get') return json({ ok: true, form: kept.form });
    if (name !== 'session.capabilities') return json({ ok: true });
    const grants = kept.actions.map((action) => ({ collection: 'settings', action }));
    return json({ ok: true, personId: 'mia', businessKey: 'alpha', grants });
  };
  return { sent, kept, fetch: fetch as typeof globalThis.fetch };
}

type Server = ReturnType<typeof server>;

const rest = async (): Promise<void> => {
  for (let turn = 0; turn < 6; turn += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one turn of the queue after another
    await settle();
  }
};

async function shown(on: Server, address = `/clients/forms/?form=${MADE_UP_FORM.id}`) {
  const { view } = await open(address, { fetch: on.fetch });
  await rest();
  const button = (words: string): HTMLButtonElement => {
    const all = view.all('.forms button') as readonly HTMLButtonElement[];
    const found = all.find((one) => (one.getAttribute('aria-label') ?? one.textContent) === words);
    if (found === undefined) throw new Error(`no button ${words}`);
    return found;
  };
  return {
    view,
    rest,
    button,
    press: async (words: string) => {
      await act(async () => {
        button(words).click();
        await Promise.resolve();
      });
      await rest();
    },
    fill: async (field: string, value: string) => {
      await view.type(`[data-field="${field}"] :is(input, textarea)`, value);
    },
    valueOf: (field: string) =>
      (view.find(`[data-field="${field}"] :is(input, textarea)`) as HTMLInputElement).value,
  };
}

const of = (on: Server, name: string) => on.sent.filter((one) => one.name === name);
const refusal = (code: string, names: readonly string[], fixes: readonly string[]) => () =>
  json({ refused: true, code, names, fixes }, 409);

it('a new form is made by its name and opened', async () => {
  const on = server(DRAFT);
  const list = await shown(on, '/clients/forms/');
  await list.view.type('[data-forms="new"] input', 'Contact us');
  await list.press('New form');
  expect(of(on, 'form.create')[0]?.body).toMatchObject({ name: 'Contact us' });
  expect(list.view.find('[data-form-state="draft"]')).not.toBeNull();
});

it('a form is filled in, published and closed, and what stops it is named at its field', async () => {
  const on = server(DRAFT);
  const page = await shown(on);
  const needed = () =>
    (page.view.all('[data-needed]') as readonly HTMLElement[]).map((one) => one.dataset['field']);
  expect(needed()).toStrictEqual([
    'websites',
    'contact',
    ...['collector', 'purpose', 'sharedWith', 'overseas', 'access', 'policyUrl'].map(
      (part) => `notice.${part}`,
    ),
  ]);
  expect(page.button('Publish').disabled).toBe(true);
  expect(page.view.text()).toContain('Don’t ask for health details, card numbers or passwords.');

  await page.fill('websites', 'https://studio.example\n');
  await page.fill('contact', 'hello@example.com');
  for (const [part, text] of Object.entries(MADE_UP_FORM.draft.notice)) {
    // oxlint-disable-next-line no-await-in-loop -- one field after another
    await page.fill(`notice.${part}`, text);
  }
  expect(needed()).toStrictEqual([]);
  await page.press('Save');
  expect(of(on, 'form.save_draft')[0]?.body).toMatchObject({
    expectedRevision: 1,
    draft: { websites: ['https://studio.example'], contact: 'hello@example.com' },
  });

  await page.press('Publish');
  expect(of(on, 'form.publish')).toHaveLength(0);
  expect(document.activeElement?.textContent).toBe('Cancel');
  await act(async () => {
    (page.view.find('[data-confirm="publish"] .btn--primary') as HTMLElement).click();
    await Promise.resolve();
  });
  await page.rest();
  expect(of(on, 'form.publish')[0]?.body).toMatchObject({ expectedRevision: 2 });
  await page.press('Close');
  await page.press('Close the form');
  expect(on.kept.form.state).toBe('closed');
});

it('the snippet copied is the one for that form, with the contact that is published', async () => {
  const writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  const page = await shown(server(MADE_UP_FORM));
  await page.press('Copy the snippet');
  const [[text]] = writeText.mock.calls as unknown as [[string]];
  expect(text).toContain('<ops-astro-form business="alpha" form="embed-contact-us-1a2b3c4d">');
  expect(text).toContain('<a href="mailto:hello@example.com">hello@example.com</a>');
  expect(text).toContain(`<script async src="${window.location.origin}/embed/form.js"></script>`);
  expect(page.view.find('.forms__snippet')?.textContent).toBe(text);
  Reflect.deleteProperty(navigator, 'clipboard');
});

it('a refused save keeps what was typed and says so at the field', async () => {
  const words = 'Send each website once as its exact address.';
  const on = server(DRAFT, {
    'form.save_draft': refusal('FIELD_VALUE_INVALID', ['draft.websites.0'], [words]),
  });
  const page = await shown(on);
  await page.fill('websites', 'studio.example/contact');
  await page.press('Save');
  expect(page.valueOf('websites')).toBe('studio.example/contact');
  expect(page.view.find('[data-field="websites"] .field__error')?.textContent).toBe(words);
});

it('a save whose answer never came keeps the words and goes again as the same one', async () => {
  let calls = 0;
  const lost: Answer = () => {
    calls += 1;
    return calls === 1 ? Promise.reject(new TypeError('network')) : applied(2);
  };
  const on = server(DRAFT, { 'form.save_draft': lost });
  const page = await shown(on);
  await page.fill('thanks', 'Typed once.');
  await page.press('Save');
  expect(page.valueOf('thanks')).toBe('Typed once.');
  await page.press('Save');
  const saves = of(on, 'form.save_draft');
  expect(saves).toHaveLength(2);
  expect(saves[1]?.body['operationId']).toBe(saves[0]?.body['operationId']);
});

it('the second of two tabs is told, overwrites nothing, and can take the newer version', async () => {
  const on = server(DRAFT, {
    'form.save_draft': refusal('VERSION_STALE', ['revision=2'], ['Read it again.']),
  });
  const page = await shown(on);
  await page.fill('thanks', 'Mine.');
  on.kept.form = { ...DRAFT, revision: 2, draft: { ...BLANK, thanks: 'Theirs.' } };
  await page.press('Save');
  expect(page.view.text()).toContain('Somebody changed this form since you opened it');
  expect(page.valueOf('thanks')).toBe('Mine.');
  await page.press('Drop my changes and show the newer version');
  expect(page.valueOf('thanks')).toBe('Theirs.');
});

it('questions are added, put in order and removed, and a list sends its choices alone', async () => {
  const on = server(MADE_UP_FORM);
  const page = await shown(on);
  await page.press('Add a question');
  await page.view.type('[data-field="questions.1"] input', 'Where are you?');
  await page.press('Move up: Where are you?');
  await page.view.type('[data-field="questions.1"] textarea', 'One\n\n Two \n');
  await page.press('Save');
  const draft = of(on, 'form.save_draft')[0]?.body['draft'] as FormContent;
  expect(draft.questions.map((one) => [one.label, one.choices])).toStrictEqual([
    ['Where are you?', []],
    ['How many people work there?', ['One', 'Two']],
  ]);
  await page.press('Remove: Where are you?');
  expect(page.view.all('.forms__question-box')).toHaveLength(1);
});

it('someone who may not change forms sees no control and is told why', async () => {
  const on = server(MADE_UP_FORM);
  on.kept.actions = ['read'];
  const page = await shown(on);
  expect(page.view.find('[data-forms-note="read-only"]')).not.toBeNull();
  const words = page.view.all('.forms button').map((one) => one.textContent);
  for (const control of ['Save', 'Publish', 'Close', 'Add a question']) {
    expect(words).not.toContain(control);
  }
  const fields = page.view.all('.forms__fields :is(input, textarea)') as HTMLInputElement[];
  expect(fields.length).toBeGreaterThan(0);
  expect(fields.every((one) => one.disabled)).toBe(true);
});

it('a list says each form’s state, websites and last enquiry', async () => {
  const page = await shown(server(MADE_UP_FORM), '/clients/forms/');
  const row = page.view.find(`[data-form="${MADE_UP_FORM.id}"]`)?.textContent ?? '';
  expect(row).toContain('Published, with changes not published');
  expect(row).toContain('https://studio.example, https://www.studio.example');
  expect(row).toContain('Last enquiry');
});
