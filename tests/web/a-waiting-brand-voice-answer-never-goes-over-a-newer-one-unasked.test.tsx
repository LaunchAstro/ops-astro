// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
//
// A brand voice answer still waiting to be saved never goes by itself over a different answer the
// page has since learned of (#3986), as in the website form: both are shown and the person
// chooses. The server here is made up: it keeps the last answer it stored for each question.

import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { BrandVoiceScreen } from '../../apps/web/src/screens/brand-voice/BrandVoice.tsx';
import { takePendingWrites } from '../../apps/web/src/session/pending-writes.ts';
import { VOICE_V5 } from '../../packages/core-records/src/voice/index.ts';
import type { VoiceAnswer } from '../../packages/core-records/src/voice/rules.ts';
import { mount, type Mounted } from '../surfaces/mount.tsx';
import { json } from './mp-2-1-support.tsx';
import { said, wait } from './website-form-support.tsx';

const CLIENT = '7a3c1f0e-0000-4000-8000-000000000001';
const [FIRST] = VOICE_V5.sections;
const codeOf = (source: string): string =>
  VOICE_V5.questions.find((each) => each.sourceId === source)!.code;
const NAME = codeOf('profile-public-name-v3');
const COLOURS = codeOf('creative-colours');
const SPACES = VOICE_V5.questions.find((each) => each.sourceId === 'creative-spaces')!;
const BOX = `[data-question="${NAME}"] input`;
const OPEN = `[data-voice-section="${FIRST!.title}"] [data-voice-open] button`;
const BACK = '[data-voice-back] button';
const SUBMIT = '[data-voice-submit] button';
const KEEP = '[data-website-keep] button';
const TAKE = '[data-website-take] button';

interface Save {
  readonly questionCode: string;
  readonly value: VoiceAnswer;
}

function server() {
  const answers = new Map<string, VoiceAnswer>(
    VOICE_V5.questions.map(({ code }) => [
      code,
      code === NAME ? said('First') : { ...said(''), note: 'Said' },
    ]),
  );
  const on = { sent: [] as Save[], submissions: 0, lost: false, gate: Promise.resolve() };
  const client = new OperationsClient({
    origin: 'http://api.test',
    businessKey: 'alpha',
    signedIn: true,
    fetch: async (url, init) => {
      const path = new URL(String(url)).pathname;
      if (path.endsWith('/session/capabilities'))
        return json({ ok: true, grants: [{ collection: 'questionnaire', action: 'write' }] });
      if (path.endsWith('/questionnaire/answer')) {
        const save = JSON.parse(String(init?.body)) as Save;
        on.sent.push(save);
        await on.gate;
        if (on.lost) throw new TypeError('offline');
        answers.set(save.questionCode, save.value);
        return json({ ok: true, recordId: null, revision: null });
      }
      if (path.endsWith('/questionnaire/submit')) {
        on.submissions += 1;
        return json({ ok: true, recordId: null, revision: null });
      }
      if (!path.endsWith('/questionnaire/get')) return new Response('{}', { status: 404 });
      return json({
        ok: true,
        questionnaire: {
          clientId: CLIENT,
          version: VOICE_V5.version,
          archived: false,
          recordId: null,
          answers: Object.fromEntries(answers),
          shows: VOICE_V5.questions.map((each) => each.code),
          followups: [],
          submissions: [],
          progress: {},
        },
      });
    },
  });
  return { client, answers, on };
}

/** The background read, as the tab makes it on coming online. */
const read = async (): Promise<void> => {
  await act(() => {
    window.dispatchEvent(new Event('online'));
  });
  await wait(0);
};
/** Stands where a promise's own resolve goes once it is made. */
const nothing = (): void => {};

const pages: Mounted[] = [];
/** The form with its first section open. */
async function form(api = server()) {
  const props = { client: api.client, clientId: CLIENT, storage: sessionStorage };
  const page = await mount(<BrandVoiceScreen {...props} grantKey="alpha:client" />);
  pages.push(page);
  await wait(0);
  await page.click(OPEN);
  await wait(0);
  return { ...api, page, read };
}

/** The person is typing "Mine" as a colleague saves another answer and the page reads it. */
async function choosing(theirs = 'Theirs') {
  const on = await form();
  await on.page.type(BOX, 'Mine');
  on.answers.set(NAME, said(theirs));
  await on.read();
  return on;
}

const asked = (page: Mounted, code = NAME): boolean =>
  page.find(`[data-website-changed="${code}"]`) !== null;
const boxOf = (page: Mounted) => page.host.querySelector<HTMLInputElement>(BOX)?.value;
const sentWords = ({ on }: Awaited<ReturnType<typeof form>>) =>
  on.sent.map((one) => one.value.main);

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

it('a colleague’s different answer while one is waiting: nothing goes by itself and both are shown', async () => {
  const at = await choosing();
  await wait(60_000);
  expect(at.on.sent).toEqual([]);
  expect(at.answers.get(NAME)?.main).toBe('Theirs');
  expect(boxOf(at.page)).toBe('Mine');
  expect(at.page.find('[data-website-mine] p')?.textContent).toBe('Mine');
  expect(at.page.find('[data-website-other] p')?.textContent).toBe('Theirs');
});

it('typing on, and changing section, do not send it either', async () => {
  const at = await choosing();
  await at.page.type(BOX, 'Mine too');
  await at.page.type(`[data-question="${COLOURS}"] input`, 'Teal');
  await at.page.click(BACK);
  await wait(2_000);
  expect(sentWords(at)).toEqual(['Teal']);
  expect(at.page.find('[data-voice-undecided]')?.textContent).toContain('1 answer was changed');
  await at.page.click(OPEN);
  await wait(0);
  expect(asked(at.page)).toBe(true);
  expect(boxOf(at.page)).toBe('Mine too');
});

it('the same answer asks no question, ticks in another order included', async () => {
  const at = await form();
  const [one, two] = SPACES.options;
  at.answers.set(SPACES.code, said([one!.code]));
  await at.read();
  await at.page.type(BOX, 'Same');
  await at.page.click(`[data-question="${SPACES.code}"] [data-option="${two!.code}"] button`);
  at.answers.set(NAME, said('Same'));
  at.answers.set(SPACES.code, said([two!.code, one!.code]));
  await at.read();
  expect(asked(at.page)).toBe(false);
  expect(asked(at.page, SPACES.code)).toBe(false);
  await wait(700);
  expect(at.answers.get(NAME)?.main).toBe('Same');
});

it('keeping my answer saves it once, over the colleague’s, and puts the focus on its box', async () => {
  const at = await choosing();
  await wait(700);
  await at.page.click(KEEP);
  await wait(700);
  expect(document.activeElement).toBe(at.page.host.querySelector(BOX));
  await at.read();
  await wait(700);
  expect(sentWords(at)).toEqual(['Mine']);
  expect(at.answers.get(NAME)?.main).toBe('Mine');
  expect(asked(at.page)).toBe(false);
});

it('using the other answer sends nothing, puts the draft away and puts the focus on its box', async () => {
  const at = await choosing();
  await at.page.click(TAKE);
  await wait(700);
  expect(document.activeElement).toBe(at.page.host.querySelector(BOX));
  expect(boxOf(at.page)).toBe('Theirs');
  await at.page.unmount();
  pages.splice(0);
  const again = await form(at);
  await wait(700);
  expect(boxOf(again.page)).toBe('Theirs');
  expect(asked(again.page)).toBe(false);
  expect(at.on.sent).toEqual([]);
});

it('Submit waits while a choice stands open and names the question, then goes in once', async () => {
  const at = await choosing();
  await at.page.click(BACK);
  await wait(0);
  await at.page.click(SUBMIT);
  await wait(0);
  expect(at.on.submissions).toBe(0);
  expect(at.on.sent).toEqual([]);
  expect(at.page.text()).toContain(
    'Choose which answer to keep for “What name does your business use publicly?” in',
  );
  await at.page.click(OPEN);
  await wait(0);
  await at.page.click(TAKE);
  await at.page.click(BACK);
  await wait(0);
  expect(at.page.text()).not.toContain('Choose which answer to keep');
  await at.page.click(SUBMIT);
  await wait(0);
  expect(at.on.submissions).toBe(1);
  expect(at.answers.get(NAME)?.main).toBe('Theirs');
});

it('sign-out hands over the other waiting answers, never the one not chosen', async () => {
  const at = await choosing();
  await at.page.type(`[data-question="${COLOURS}"] input`, 'Teal');
  const writes = takePendingWrites(at.client);
  await act(async () => {
    await Promise.all(writes.map(async (write) => await write(new AbortController().signal)));
  });
  expect(at.on.sent.map((one) => one.questionCode)).toEqual([COLOURS]);
});

it('a tab opened again with the answer still waiting asks before it is sent', async () => {
  const at = await form();
  at.on.lost = true;
  await at.page.type(BOX, 'Mine');
  await wait(700);
  await at.page.unmount();
  pages.splice(0);
  at.on.lost = false;
  at.answers.set(NAME, said('Theirs'));
  const again = await form(at);
  expect(asked(again.page)).toBe(true);
  expect(boxOf(again.page)).toBe('Mine');
  await again.page.click(BACK);
  await wait(0);
  await again.page.click(SUBMIT);
  await wait(0);
  expect(sentWords(at)).toEqual(['Mine']);
  expect(at.answers.get(NAME)?.main).toBe('Theirs');
});

it('this page’s own earlier answer is no question, landed or not heard of', async () => {
  const at = await form();
  let land = nothing;
  at.on.gate = new Promise<void>((resolve) => {
    land = resolve;
  });
  await at.page.type(BOX, 'Older');
  await wait(700);
  await at.page.type(BOX, 'Newer');
  at.answers.set(NAME, said('Older'));
  await at.read();
  expect(asked(at.page)).toBe(false);
  land();
  await wait(700);
  await at.read();
  expect(asked(at.page)).toBe(false);
  expect(sentWords(at)).toEqual(['Older', 'Newer']);
  expect(at.answers.get(NAME)?.main).toBe('Newer');
});

it('an answer held back goes by itself once a later read shows the one it was typed over', async () => {
  const at = await choosing();
  await wait(700);
  expect(at.on.sent).toEqual([]);
  at.answers.set(NAME, said('First'));
  await at.read();
  await wait(0);
  expect(asked(at.page)).toBe(false);
  expect(sentWords(at)).toEqual(['Mine']);
});
