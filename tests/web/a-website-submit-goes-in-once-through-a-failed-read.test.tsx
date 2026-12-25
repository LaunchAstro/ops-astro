// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
//
// The website form while its background read fails and comes back (#3356), against a stand-in of
// the operation register: a known operation id is answered with what it first answered, a new one
// is new work. A submit goes in once however often the same answers are pressed until the page
// shows it. Saves of one question land in the order they were typed, and typed words stay.

import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { WebsiteScreen } from '../../apps/web/src/screens/website-onboarding/WebsiteScreen.tsx';
import { takePendingWrites } from '../../apps/web/src/session/pending-writes.ts';
import type { VoiceAnswer, VoiceAnswers } from '../../packages/core-records/src/voice/rules.ts';
import { WEBSITE_V1 } from '../../packages/core-records/src/voice/website-definition.ts';
import { mount, settle, type Mounted } from '../surfaces/mount.tsx';
import { json } from './mp-2-1-support.tsx';

const CLIENT = '7a3c1f0e-0000-4000-8000-000000000001';
const said = (main: string): VoiceAnswer => ({ main, followup: '', note: '' });
const PHONE = WEBSITE_V1.questions.find((each) => each.sourceId === 'w-facts-phone')!.code;
const FACTS = WEBSITE_V1.sections.find((each) => each.questionCodes.includes(PHONE))!.id;
const BOX = `[data-question="${PHONE}"] input`;
const AT = '2026-12-26T00:00:00.000Z';
const SUBMIT = '[data-website-submit] button';
const OPEN = `[data-website-section="${FACTS}"] button`;
const AWAY = '[data-outcome="unavailable"]';

/** Every question answered, so the form may be submitted. */
const READY: VoiceAnswers = Object.fromEntries(
  WEBSITE_V1.questions.map(({ code, kind, options, linkHosts }) => {
    const main = options[0]?.code ?? 'Made up';
    if (linkHosts.length > 0) return [code, said('https://harbour.sharepoint.com/files')];
    return [code, kind === 'tick' ? { ...said(''), main: [main] } : said(main)];
  }),
);

/** What becomes of a write: done and said, done and its answer lost, too busy, or done later. */
type Fate = 'done' | 'lost' | 'busy' | Promise<void>;
interface Sent {
  readonly path: 'answer' | 'submit';
  readonly operationId: string;
  readonly value?: VoiceAnswer;
}

// oxlint-disable-next-line max-lines-per-function -- one stand-in: the register, the form's rows and its reads
function server() {
  const sent: Sent[] = [];
  const known = new Set<string>();
  // Reads answer once `reading` has passed.
  const reading = Promise.resolve();
  const state = { answers: READY, submissions: 0, archived: false, down: false, reading };
  const fates: Fate[] = [];
  const work = ({ path, operationId, value }: Sent): void => {
    if (known.has(operationId)) return;
    known.add(operationId);
    if (path === 'submit') state.submissions += 1;
    else state.answers = { ...state.answers, [PHONE]: value! };
  };
  const write = async (one: Sent): Promise<Response> => {
    sent.push(one);
    const fate = fates.shift() ?? 'done';
    if (fate === 'busy')
      return json({ refused: true, code: 'QUOTA_EXCEEDED', names: [], fixes: ['Wait.'] }, 429);
    if (typeof fate !== 'string') await fate;
    work(one);
    if (fate === 'lost') throw new TypeError('offline');
    return json({ ok: true, detail: {} });
  };
  const questionnaire = () => ({
    clientId: CLIENT,
    version: WEBSITE_V1.version,
    archived: state.archived,
    answers: state.answers,
    offers: {},
    submissions: Array.from({ length: state.submissions }, () => ({ submittedAt: AT })),
  });
  const client = new OperationsClient({
    origin: 'http://api.test',
    businessKey: 'alpha',
    signedIn: true,
    fetch: async (url, init) => {
      const path = new URL(String(url)).pathname;
      if (path.endsWith('/session/capabilities'))
        return json({ ok: true, grants: [{ collection: 'questionnaire', action: 'write' }] });
      const body = JSON.parse(String(init?.body ?? '{}')) as Omit<Sent, 'path'>;
      if (path.endsWith('/questionnaire/answer')) return await write({ ...body, path: 'answer' });
      if (path.endsWith('/questionnaire/submit')) return await write({ ...body, path: 'submit' });
      if (!path.endsWith('/questionnaire/get')) return new Response('{}', { status: 404 });
      await state.reading;
      if (state.down) throw new TypeError('offline');
      return json({ ok: true, questionnaire: questionnaire() });
    },
  });
  const ids = (path: Sent['path']) =>
    sent.filter((one) => one.path === path).map((one) => one.operationId);
  /** What becomes of the next writes, in the order they are sent. */
  const next = (...these: Fate[]) => void fates.push(...these);
  return { client, sent, state, ids, next };
}

const wait = async (ms: number): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
  await settle();
};

const nothing = (): void => {};
const lostAfter = async (gate: Promise<void>): Promise<void> => {
  await gate;
  throw new TypeError('offline');
};
/** A write held on its way until `land`. */
function held() {
  let open: () => void = nothing;
  const gate = new Promise<void>((resolve) => {
    open = resolve;
  });
  return {
    gate,
    land: async () => {
      open();
      await wait(0);
    },
  };
}

async function form(storage: Storage | null = sessionStorage) {
  const api = server();
  const props = { client: api.client, grantKey: 'alpha:client', clientId: CLIENT, storage };
  const page = await mount(<WebsiteScreen {...props} />);
  await wait(0);
  /** The background read, as the tab makes it on coming online. */
  const read = async (): Promise<void> => {
    await act(() => {
      window.dispatchEvent(new Event('online'));
    });
    await wait(0);
  };
  const drop = async () => {
    api.state.down = true;
    await read();
    expect(page.host.querySelector(AWAY), 'setup: the form is off the page').not.toBeNull();
  };
  const back = async () => {
    api.state.down = false;
    await read();
    expect(page.host.querySelector(AWAY), 'setup: the form is back').toBeNull();
  };
  return { api, page, read, drop, back };
}

const press = async (page: Mounted): Promise<void> => {
  await page.click(SUBMIT);
  await wait(0);
};
const boxOf = (page: Mounted): string | undefined =>
  page.host.querySelector<HTMLInputElement>(BOX)?.value;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
});
afterEach(() => {
  vi.useRealTimers();
  sessionStorage.clear();
});

it('a submit whose answer was lost goes in once when pressed again after a failed read', async () => {
  const { api, page, drop, back } = await form();
  api.next('lost');
  await press(page);
  await drop();
  await back();
  await press(page);
  expect(api.ids('submit')).toHaveLength(2);
  expect(new Set(api.ids('submit')).size).toBe(1);
  expect(api.state.submissions).toBe(1);
});

it('a submit still on its way when the form returns goes in once, and the page then says so', async () => {
  const { api, page, drop, back } = await form();
  const slow = held();
  api.next(slow.gate);
  await page.click(SUBMIT);
  await drop();
  await back();
  await press(page);
  await slow.land();
  expect(api.state.submissions).toBe(1);
  expect(page.text()).toContain('Submitted on');
});

it('a submit that landed is the same one until the page shows it, and a new one after', async () => {
  const { api, page } = await form();
  const reading = held();
  api.state.reading = reading.gate;
  await press(page);
  expect(page.text(), 'setup: the page does not show it yet').not.toContain('Submitted on');
  await press(page);
  expect(api.state.submissions).toBe(1);
  await reading.land();
  expect(page.text()).toContain('Submitted on');
  await press(page);
  expect(api.state.submissions).toBe(2);
});

it('a submit pressed again after "too busy" keeps the id of the lost one', async () => {
  const { api, page } = await form();
  api.next('lost', 'busy');
  await press(page);
  await press(page);
  await press(page);
  expect(api.ids('submit')).toHaveLength(3);
  expect(api.state.submissions).toBe(1);
});

it('an answer typed after a slow one lands after it, though the form went and came back', async () => {
  const { api, page, drop, back } = await form();
  const slow = held();
  await page.click(OPEN);
  await page.type(BOX, 'Older');
  api.next(slow.gate);
  await wait(700);
  await page.type(BOX, 'Newer');
  await drop();
  await back();
  await wait(700);
  await slow.land();
  await wait(700);
  expect(api.sent.map((one) => one.value?.main)).toEqual(['Older', 'Newer']);
  expect(api.state.answers[PHONE]?.main).toBe('Newer');
  expect(boxOf(page)).toBe('Newer');
});

it('an answer whose save was lost as the read failed goes again under its first id', async () => {
  const { api, page, drop, back } = await form();
  const slow = held();
  await page.click(OPEN);
  await page.type(BOX, 'Typed');
  api.next(lostAfter(slow.gate));
  await wait(700);
  await drop();
  await slow.land();
  await back();
  expect(api.ids('answer')).toHaveLength(2);
  expect(new Set(api.ids('answer')).size).toBe(1);
  expect(api.state.answers[PHONE]?.main).toBe('Typed');
});

it('an answer waits through a failed read with the browser’s storage off', async () => {
  const { api, page, drop, back } = await form(null);
  await page.click(OPEN);
  await page.type(BOX, 'Typed');
  await drop();
  await wait(2_000);
  expect(api.sent).toEqual([]);
  await back();
  expect(boxOf(page)).toBe('Typed');
  expect(api.state.answers[PHONE]?.main).toBe('Typed');
});

it('an answer is handed over at sign-out while the form is off the page', async () => {
  const { api, page, drop } = await form();
  await page.click(OPEN);
  await page.type(BOX, 'Typed');
  await drop();
  const writes = takePendingWrites(api.client);
  await act(async () => {
    await Promise.all(writes.map(async (write) => await write(new AbortController().signal)));
  });
  expect(api.state.answers[PHONE]?.main).toBe('Typed');
});

it('an answer changed by a colleague while the form was off the page shows as theirs', async () => {
  const { api, page, drop, back } = await form();
  await page.click(OPEN);
  await page.type(BOX, 'Mine');
  await wait(700);
  await drop();
  api.state.answers = { ...api.state.answers, [PHONE]: said('Theirs') };
  await back();
  expect(boxOf(page)).toBe('Theirs');
  expect(api.sent).toHaveLength(1);
});

it('an answer that came due while the client was archived is saved once it is restored', async () => {
  const { api, page, read } = await form();
  await page.click(OPEN);
  await page.type(BOX, 'Typed');
  api.state.archived = true;
  await read();
  await wait(700);
  expect(api.sent).toEqual([]);
  api.state.archived = false;
  await read();
  expect(api.state.answers[PHONE]?.main).toBe('Typed');
});
