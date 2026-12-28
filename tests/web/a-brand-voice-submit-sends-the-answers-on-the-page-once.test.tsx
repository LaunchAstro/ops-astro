// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
//
// The brand voice questionnaire clients fill in themselves (#3814). A submit
// sends what is on the page or says which answer is not saved; pressing it
// again after a lost answer is one submission; and a slow save, from this visit
// or an earlier one, never costs the person a newer answer. The server here is
// made up: it keeps the last answer it stored and what each submission held.

import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { BrandVoiceScreen } from '../../apps/web/src/screens/brand-voice/BrandVoice.tsx';
import { draftStore } from '../../apps/web/src/screens/brand-voice/drafts.ts';
import { SessionStore } from '../../apps/web/src/session/token.ts';
import { VOICE_V5 } from '../../packages/core-records/src/voice/index.ts';
import type { VoiceAnswer } from '../../packages/core-records/src/voice/rules.ts';
import { hostedStandIn, realtimeOn } from '../support/hosted-stand-in.ts';
import { mount, type Mounted } from '../surfaces/mount.tsx';
import { json } from './mp-2-1-support.tsx';

const CLIENT = '7a3c1f0e-0000-4000-8000-000000000001';
const LINE = 'q_9b3091711feb';
const PROMPT = 'What name does your business use publicly?';
const SECTION = 'Your story and your shoot';
const BOX = `[data-question="${LINE}"] input`;
const SUBMIT = '[data-voice-submit] button';
const said = (main: string): VoiceAnswer => ({ main, followup: '', note: '' });
const TODAY = '2026-12-24T01:00:00.000Z';

type Body = Readonly<Record<string, unknown>>;
let realtime: ReturnType<typeof realtimeOn>;
let page: Mounted | undefined;
beforeEach(() => {
  realtime = realtimeOn();
  new SessionStore(sessionStorage).set({
    portal: null,
    businessKey: 'alpha',
    email: 'client@example.test',
  });
});
afterEach(async () => {
  await page?.unmount();
  page = undefined;
  realtime.stop();
  sessionStorage.clear();
});

/** The tab's clock moved on, and what that starts settled (`realtimeOn` holds the timers). */
const wait = async (ms: number): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};
const PAUSE = 800;

/** Every question answered with a note, so the questionnaire may be submitted. */
const answered = () =>
  new Map<string, VoiceAnswer>(
    VOICE_V5.questions.map(({ code }) => [
      code,
      code === LINE ? said('First name') : { main: '', followup: '', note: 'Said' },
    ]),
  );

const questionnaireOf = (answers: ReadonlyMap<string, VoiceAnswer>, submitted: boolean) => ({
  ok: true,
  questionnaire: {
    clientId: CLIENT,
    version: VOICE_V5.version,
    archived: false,
    recordId: null,
    answers: Object.fromEntries(answers),
    shows: VOICE_V5.questions.map((each) => each.code),
    followups: [],
    submissions: submitted ? [{ submittedAt: TODAY }] : [],
    progress: {},
  },
});

function server() {
  const answers = answered();
  const submissions: { readonly operationId: unknown; readonly line: unknown }[] = [];
  const asked: string[] = [];
  const on = {
    /** The answers whose save is lost on the way. */
    loses: (_main: unknown): boolean => false,
    /** What a save of this answer waits for before the server stores it. */
    holds: new Map<unknown, Promise<void>>(),
    losesSubmitAnswer: false,
    readsFail: false,
  };
  const save = async (body: Body): Promise<Response> => {
    const value = body['value'] as { main: string; followup: string; note: string };
    asked.push(value.main);
    if (on.loses(value.main)) throw new TypeError('Failed to fetch');
    await on.holds.get(value.main);
    answers.set(String(body['questionCode']), value);
    return json({ ok: true, recordId: null, revision: null });
  };
  const submit = async (body: Body): Promise<Response> => {
    const { operationId } = body;
    if (!submissions.some((each) => each.operationId === operationId))
      submissions.push({ operationId, line: answers.get(LINE)?.main });
    await on.holds.get('submit');
    if (on.losesSubmitAnswer) throw new TypeError('Failed to fetch');
    return json({ ok: true, recordId: null, revision: null });
  };
  const hosted = hostedStandIn(async (url, init) => {
    const path = new URL(String(url)).pathname;
    const body = JSON.parse(String(init?.body ?? '{}')) as Body;
    if (path.endsWith('/session/capabilities'))
      return json({ ok: true, grants: [{ collection: 'questionnaire', action: 'write' }] });
    if (path.endsWith('/questionnaire/get') && !on.readsFail)
      return json(questionnaireOf(answers, submissions.length > 0));
    if (path.endsWith('/questionnaire/answer')) return await save(body);
    if (path.endsWith('/questionnaire/submit')) return await submit(body);
    return new Response('{}', { status: 404 });
  }, realtime.fake);
  const client = new OperationsClient({
    origin: 'http://api.test',
    businessKey: 'alpha',
    signedIn: true,
    fetch: hosted.fetch,
  });
  return { ...hosted, client, on, answers, submissions, asked };
}
type Server = ReturnType<typeof server>;

const visit = async (api: Server): Promise<Mounted> => {
  page = await mount(
    <BrandVoiceScreen
      client={api.client}
      grantKey="alpha:client"
      clientId={CLIENT}
      storage={sessionStorage}
    />,
  );
  await wait(20);
  return page;
};
const openSection = async (view: Mounted): Promise<void> => {
  await view.click(`[data-voice-section="${SECTION}"] [data-voice-open] button`);
  await wait(20);
};
const back = async (view: Mounted): Promise<void> => {
  await view.click('[data-voice-back] button');
  await wait(20);
};
const submit = async (view: Mounted): Promise<void> => {
  await view.click(SUBMIT);
  await wait(20);
};
const line = (view: Mounted) => view.host.querySelector<HTMLInputElement>(BOX)?.value;
const heldLine = () => draftStore(sessionStorage, 'alpha').of(CLIENT)[LINE]?.main;

describe('submitting the brand voice questionnaire', () => {
  it('a save that fails stops the submit and is named; the next one sends the answer on the page', async () => {
    const api = server();
    const view = await visit(api);
    await openSection(view);
    api.on.loses = () => true;
    await view.type(BOX, 'Newest name');
    await wait(PAUSE);
    await back(view);
    await submit(view);
    expect(api.submissions).toEqual([]);
    expect(view.text()).toContain(PROMPT);
    expect(heldLine()).toBe('Newest name');

    api.on.loses = () => false;
    await submit(view);
    expect(api.submissions.map((each) => each.line)).toEqual(['Newest name']);
    expect(heldLine()).toBeUndefined();
  });

  it('pressed again after a lost answer it is one submission, and a new one once an answer changed', async () => {
    const api = server();
    const view = await visit(api);
    api.on.losesSubmitAnswer = true;
    await submit(view);
    await submit(view);
    expect(api.submissions.map((each) => each.line)).toEqual(['First name']);

    await openSection(view);
    await view.type(BOX, 'Changed since');
    await wait(PAUSE);
    await back(view);
    api.on.losesSubmitAnswer = false;
    await submit(view);
    expect(api.submissions.map((each) => each.line)).toEqual(['First name', 'Changed since']);
  });
});

it.each(['lost', 'on its way'])('a submit %s when a read fails keeps its id', async (end) => {
  const api = server();
  const view = await visit(api);
  await api.joined();
  api.on.losesSubmitAnswer = end === 'lost';
  if (end !== 'lost') api.on.holds.set('submit', new Promise(() => {}));
  await submit(view);
  Object.assign(api.on, { readsFail: true, losesSubmitAnswer: false, holds: new Map() });
  await api.changed(`questionnaire:${CLIENT}`);
  expect(view.host.querySelector(SUBMIT)).toBeNull();
  api.on.readsFail = false;
  await view.click('[data-outcome="unavailable"] button');
  await wait(20);
  await submit(view);
  expect(api.submissions).toHaveLength(1);
});

describe('an answer changed by somebody else', () => {
  it('shows after a reread once this page’s own is saved, and never over words being typed', async () => {
    const api = server();
    const view = await visit(api);
    await api.joined();
    await openSection(view);
    await view.type(BOX, 'Mine, saved');
    await wait(PAUSE);
    expect(api.answers.get(LINE)?.main).toBe('Mine, saved');
    expect(line(view)).toBe('Mine, saved');

    api.answers.set(LINE, { ...said('A colleague’s, later'), note: '' });
    await api.changed(`questionnaire:${CLIENT}`);
    await wait(20);
    expect(line(view)).toBe('A colleague’s, later');

    await view.type(BOX, 'Being typed');
    api.answers.set(LINE, { ...said('Later still'), note: '' });
    await api.changed(`questionnaire:${CLIENT}`);
    expect(line(view)).toBe('Being typed');
  });
});

/** A save of 'Older' still on its way when the page is left, and the page opened again. */
async function leftWithASaveOut() {
  const api = server();
  let land: (() => void) | undefined;
  api.on.holds.set(
    'Older',
    new Promise<void>((resolve) => {
      land = resolve;
    }),
  );
  const first = await visit(api);
  await openSection(first);
  await first.type(BOX, 'Older');
  await wait(PAUSE);
  expect(api.asked).toEqual(['Older']);
  await first.unmount();
  const view = await visit(api);
  await openSection(view);
  await view.type(BOX, 'Newer');
  return { api, view, land: () => land?.() };
}

describe('a slow save from a visit the person left', () => {
  it('leaves a newer answer that could not be saved in the browser, still said to be there', async () => {
    const { api, view, land } = await leftWithASaveOut();
    api.on.loses = (main) => main === 'Newer';
    await wait(PAUSE);
    land();
    await wait(50);
    expect(heldLine()).toBe('Newer');
    expect(line(view)).toBe('Newer');
    expect(view.find(`[data-question="${LINE}"] [data-save="failed"]`)).not.toBeNull();
  });

  it('does not store the older answer over a newer one', async () => {
    const { api, land } = await leftWithASaveOut();
    await wait(PAUSE);
    land();
    await wait(50);
    expect(api.answers.get(LINE)?.main).toBe('Newer');
    expect(heldLine()).toBeUndefined();
  });
});

it('an answer saved after the tab refused to hold it leaves no older one behind', () => {
  const values = new Map<string, string>();
  let full = false;
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (full) throw new Error('storage is full');
      values.set(key, value);
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
  } as unknown as Storage;
  const store = draftStore(storage, 'alpha');
  store.put(CLIENT, LINE, said('Held in the tab'));
  full = true;
  store.put(CLIENT, LINE, said('Held on the page only'));
  full = false;
  store.drop(CLIENT, LINE, said('Held on the page only'));
  expect(draftStore(storage, 'alpha').of(CLIENT)).toEqual({});
});
