// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
//
// Signing out while a question waits for the person to choose between their answer and a
// colleague's (#3988): the page names the question before their words are gone, and they go back
// or sign out all the same. The undecided answer is never sent, the other waiting ones are, and
// with nothing to choose signing out asks nothing. The website form is asked through the hook
// the application calls, the brand voice form through the application itself. All made up.

import { act, useState, type ReactElement } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { App } from '../../apps/web/src/App.tsx';
import type { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { useLeaving } from '../../apps/web/src/session/leaving.tsx';
import { heldBackWrites } from '../../apps/web/src/session/pending-writes.ts';
import { SessionStore } from '../../apps/web/src/session/token.ts';
import { WEBSITE_V1 } from '../../packages/core-records/src/voice/website-definition.ts';
import { AI_PERMISSION_READS } from '../visual/made-up-ai-permission.ts';
import { CLIENT_READS } from '../visual/made-up-client-record.ts';
import { mount, settle, type Mounted } from '../surfaces/mount.tsx';
import { json } from './mp-2-1-support.tsx';
import { BOX, OPEN, PHONE, boxOf, codeOf, form, said, wait } from './website-form-support.tsx';

const EMAIL = codeOf('w-facts-public-email');
const KEEP = '[data-website-keep] button';
const PROMPT = WEBSITE_V1.questions.find(({ code }) => code === PHONE)!.prompt;
const ASKED = '[data-confirm="sign-out"]';
const BACK = `${ASKED} [data-confirm-keep]`;
const ANYWAY = `${ASKED} [data-confirm-leave]`;

/** The step is drawn on the body, beside the page. */
const step = (selector = ASKED): HTMLElement | null => document.querySelector(selector);
const press = async (selector: string): Promise<void> => {
  const button = step(selector);
  if (button === null) throw new Error(`nothing matches ${selector}`);
  await act(() => {
    button.click();
  });
};

const pages: Mounted[] = [];
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
});
afterEach(async () => {
  for (const page of pages.splice(0)) {
    // oxlint-disable-next-line no-await-in-loop -- one page after another
    await page.unmount();
  }
  vi.useRealTimers();
  sessionStorage.clear();
});

/** The website form, and beside it the application's Sign out, which hands the saves over. */
async function website() {
  const on = await form();
  pages.push(on.page);
  const out = { times: 0 };
  function Frame(props: { readonly client: OperationsClient }): ReactElement {
    const { leave, leaving } = useLeaving(props.client, (writes) => {
      out.times += 1;
      for (const write of writes) void write(new AbortController().signal);
    });
    return (
      <>
        <button type="button" data-out onClick={leave}>
          Sign out
        </button>
        {leaving}
      </>
    );
  }
  const frame = await mount(<Frame client={on.api.client} />);
  pages.push(frame);
  const signOut = async (): Promise<void> => {
    frame.host.querySelector<HTMLElement>('[data-out]')?.focus();
    await frame.click('[data-out]');
    await wait(0);
  };
  return { ...on, frame, out, signOut };
}

/** The person typed "Mine" and an email as the reads failed; a colleague saved "Theirs". */
async function choosing() {
  const on = await website();
  await on.page.click(OPEN);
  await on.page.type(BOX, 'Mine');
  await on.drop();
  on.api.elsewhere({ [PHONE]: said('Theirs') });
  await on.back();
  await wait(2_000);
  expect(on.page.find(`[data-website-changed="${PHONE}"]`), 'setup: a choice').not.toBeNull();
  return on;
}

it('website form: the question is named before the words are gone, and nobody is signed out yet', async () => {
  const { api, out, signOut } = await choosing();
  await signOut();
  expect(step()?.getAttribute('role')).toBe('alertdialog');
  expect(step()?.textContent).toContain(PROMPT);
  expect(out.times).toBe(0);
  expect(api.sent).toEqual([]);
});

it('website form: going back keeps the words and the choice, and choosing lets the next sign-out go', async () => {
  const { api, page, frame, out, signOut } = await choosing();
  await signOut();
  expect(document.activeElement).toBe(step(BACK));
  await press(BACK);
  expect(step()).toBeNull();
  expect(document.activeElement).toBe(frame.find('[data-out]'));
  expect(out.times).toBe(0);
  expect(boxOf(page)).toBe('Mine');
  await page.click(KEEP);
  await wait(700);
  expect(api.sent.map((one) => one.value?.main)).toEqual(['Mine']);
  await signOut();
  expect(step()).toBeNull();
  expect(out.times).toBe(1);
});

it('website form: Escape goes back', async () => {
  const { out, signOut } = await choosing();
  await signOut();
  await act(() => {
    step(BACK)?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });
  expect(step()).toBeNull();
  expect(out.times).toBe(0);
});

it('website form: signing out anyway sends the other waiting answers and never the undecided one', async () => {
  const { api, page, out, signOut } = await choosing();
  await page.type(`[data-question="${EMAIL}"] input`, 'made-up@example.test');
  await signOut();
  expect(api.sent).toEqual([]);
  await press(ANYWAY);
  await wait(0);
  expect(out.times).toBe(1);
  expect(step()).toBeNull();
  expect(api.sent.map((one) => one.questionCode)).toEqual([EMAIL]);
  expect(api.state.answers[PHONE]?.main).toBe('Theirs');
});

it('website form: with no choice open, a waiting answer goes and nothing is asked', async () => {
  const { api, page, out, signOut } = await website();
  await page.click(OPEN);
  await page.type(BOX, 'Mine');
  await signOut();
  expect(step()).toBeNull();
  expect(out.times).toBe(1);
  expect(api.sent.map((one) => one.value?.main)).toEqual(['Mine']);
});

it('another client’s connection is told nothing of this one’s open choice', async () => {
  const { api } = await choosing();
  const other = await form(null);
  pages.push(other.page);
  expect(heldBackWrites(api.client)).toHaveLength(1);
  expect(heldBackWrites(other.api.client)).toEqual([]);
});

const VOICE = CLIENT_READS['questionnaire.get'];
const CLIENT = VOICE.questionnaire.clientId;
const NAME = 'q_9b3091711feb';
const NAME_BOX = `[data-question="${NAME}"] input`;

/** The made-up server: what was sent to it, and another answer saved there by a colleague. */
function server() {
  const sent: string[] = [];
  let questionnaire: unknown = VOICE;
  const own: typeof globalThis.fetch = async (input) => {
    const path = String(input);
    await Promise.resolve();
    if (path.endsWith('/questionnaire/get')) return json(questionnaire);
    if (path.endsWith('/client/ai_permission'))
      return json(AI_PERMISSION_READS['client.ai_permission']);
    if (path.endsWith('/session/capabilities'))
      return json({ grants: [{ collection: 'questionnaire', action: 'write' }] });
    if (path.endsWith('/questionnaire/answer') || path.endsWith('/session/end')) sent.push(path);
    return json({ ok: true });
  };
  const saved = (main: string): void => {
    const { answers } = VOICE.questionnaire;
    questionnaire = {
      ...VOICE,
      questionnaire: { ...VOICE.questionnaire, answers: { ...answers, [NAME]: said(main) } },
    };
  };
  return { sent, own, saved };
}

/** The application with the brand voice form's first section open, for a person who may answer. */
async function app() {
  const sessions = new SessionStore(sessionStorage);
  sessions.set({
    portal: null,
    businessKey: 'alpha',
    email: 'first@example.test',
    sessionId: 'old-session',
  });
  const { sent, own, saved } = server();
  function Page(): ReactElement {
    const [path, navigate] = useState(`/portal/${CLIENT}/brand-voice/`);
    return (
      <App
        path={path}
        navigate={navigate}
        sessions={sessions}
        gotrueUrl="http://identity.invalid"
        apiOrigin=""
        fetch={own}
        storage={sessionStorage}
        clientAccess={(business, id) => business === 'alpha' && id === CLIENT}
      />
    );
  }
  const page = await mount(<Page />);
  pages.push(page);
  await act(vi.dynamicImportSettled);
  await settle();
  await page.click('[data-voice-section] [data-voice-open] button');
  await wait(0);
  /** A colleague saves another answer, and the page reads it. */
  const elsewhere = async (main: string): Promise<void> => {
    saved(main);
    await act(() => {
      window.dispatchEvent(new Event('online'));
    });
    await wait(0);
  };
  const signOut = async (): Promise<void> => {
    await page.click('.who__trigger');
    await page.click('.who__menu .who__sign-out');
    await wait(0);
  };
  return { page, sessions, sent, elsewhere, signOut };
}

it('brand voice form, in the application: the question is named first, and going back keeps the session and the words', async () => {
  const on = await app();
  await on.page.type(NAME_BOX, 'Mine');
  await on.elsewhere('Theirs');
  await on.signOut();
  expect(step()?.querySelectorAll('li')).toHaveLength(1);
  expect(on.sessions.session).not.toBeNull();
  await press(BACK);
  expect(on.page.host.querySelector<HTMLInputElement>(NAME_BOX)?.value).toBe('Mine');
  expect(on.sessions.session).not.toBeNull();
  await on.signOut();
  await press(ANYWAY);
  await wait(0);
  expect(on.sessions.session).toBeNull();
  expect(step()).toBeNull();
  expect(on.page.find('#signin-email')).not.toBeNull();
  // The sign-out recorded, then its cookie ended (`sign-out.ts`), and the undecided answer never sent.
  expect(on.sent).toEqual(['/api/b/alpha/session/end', '/api/session/end']);
});

it('brand voice form, in the application: with no choice open signing out asks nothing', async () => {
  const on = await app();
  await on.page.type(NAME_BOX, 'Mine');
  await on.signOut();
  expect(step()).toBeNull();
  expect(on.sessions.session).toBeNull();
  expect(on.sent[0]).toBe('/api/b/alpha/questionnaire/answer');
});

/** The application's Sign out alone, whose client can be changed under it. */
function Swapped(props: { readonly client: OperationsClient }): ReactElement {
  const { leave, leaving } = useLeaving(props.client, () => {});
  return (
    <>
      <button type="button" data-out onClick={leave} />
      {leaving}
    </>
  );
}

it('a session that ends while the question is asked takes the question with it', async () => {
  const { api, frame, signOut } = await choosing();
  await signOut();
  const other = await form(null);
  pages.push(other.page);
  await press(BACK);
  await frame.render(<Swapped client={api.client} />);
  await frame.click('[data-out]');
  expect(step()).not.toBeNull();
  await frame.render(<Swapped client={other.api.client} />);
  expect(step()).toBeNull();
});
