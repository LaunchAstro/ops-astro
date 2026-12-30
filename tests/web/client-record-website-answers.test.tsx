// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
/* oxlint-disable max-lines-per-function -- one suite on one stand-in, its cases in order */
//
// A client's record shows the client's website answers read only, below their brand voice (#3911):
// that there are none yet, or the progress, the submitted dates and the answers. A reader the
// server refuses sees no sign of a section, and is not asked for again. A stand-in answers; all is
// made up. The real server: `client-record-website-answers-isolation-api.test.tsx`.

import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FLOOR_MS } from '../../apps/web/src/data/live.ts';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import type { VoiceAnswer, VoiceAnswers } from '../../packages/core-records/src/voice/rules.ts';
import { WEBSITE_V1 } from '../../packages/core-records/src/voice/website-definition.ts';
import {
  websiteProgress,
  websiteReadiness,
} from '../../packages/core-records/src/voice/website-rules.ts';
import { hostedStandIn, realtimeOn } from '../support/hosted-stand-in.ts';
import type { FakeRealtime } from '../support/fake-realtime.ts';
import { settle, type Mounted } from '../surfaces/mount.tsx';
import { CLIENT, openCard, recordAt, type RefusalCode, type Stand } from './client-card-world.tsx';
import { json } from './mp-2-1-support.tsx';

const SUBMITTED_AT = '2026-12-02T03:30:00.000Z';
const DAY = new Intl.DateTimeFormat('en-AU', { dateStyle: 'medium' });
const WHEN = new Intl.DateTimeFormat('en-AU', { dateStyle: 'medium', timeStyle: 'short' });
const SECTION = '[data-website-answers]';

const question = (source: string) => WEBSITE_V1.questions.find((each) => each.sourceId === source)!;
const PHONE = question('w-facts-phone');
const DAYS = question('w-facts-days');
const LOGO = question('w-link-logo');
const LOGO_URL = 'https://harbour.sharepoint.com/website/logo';
const monday = DAYS.options.find((option) => option.text === 'Monday')!;
const said = (main: VoiceAnswer['main'], note = ''): VoiceAnswer => ({ main, followup: '', note });
const ANSWERS: VoiceAnswers = {
  [PHONE.code]: said('07 5555 0101', 'Mornings only'),
  [DAYS.code]: said([monday.code]),
  [LOGO.code]: said(LOGO_URL),
};
const SUBMISSION = {
  submissionId: 'c9e2f3a1-0000-4000-8000-0000000000bb',
  version: WEBSITE_V1.version,
  submittedBy: 'a1b2c3d4-0000-4000-8000-0000000000cc',
  submittedAt: SUBMITTED_AT,
  copiedFrom: null,
  copiedAt: null,
};

/** The website form as the server answers it, counted by the form's own rules. */
const website = (
  answers: VoiceAnswers,
  submissions: readonly unknown[] = [],
  history: Readonly<Record<string, readonly unknown[]>> = {},
) => {
  const { required, remaining, ready, missingLinks } = websiteReadiness(WEBSITE_V1, answers);
  return {
    ok: true,
    questionnaire: {
      clientId: CLIENT.clientId,
      form: 'website_onboarding',
      version: WEBSITE_V1.version,
      archived: false,
      recordId: Object.keys(answers).length === 0 ? null : 'b5d1c2a0-0000-4000-8000-0000000000aa',
      answers,
      shows: [],
      followups: [],
      progress: {
        ...websiteProgress(WEBSITE_V1, answers),
        required,
        remaining,
        ready,
        missingLinks,
      },
      submissions,
      history,
      offers: {},
    },
  };
};

type Answer = object | RefusalCode | 'NOT_FOUND' | 'down' | 'never';
const STATUS = { SCOPE_NOT_GRANTED: 403, NOT_FOUND: 404, QUOTA_EXCEEDED: 429 } as const;

/** The card's server: the record, and the website form answered by whatever `now` holds. */
function standIn(first: Answer, realtime?: FakeRealtime) {
  const sent: Stand['sent'] = [];
  const state = { now: first };
  const hosted = hostedStandIn(async (url, init) => {
    const { pathname: path } = new URL(String(url));
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    if (path.endsWith('/client/list'))
      return json({ ok: true, clients: [{ ...CLIENT, industry: 'Dental' }] });
    if (path.endsWith('/record/get')) return json(recordAt(3));
    // Every other read, brand voice included, is refused: what the card says is the website's.
    const asked = path.endsWith('/questionnaire/get') && body['form'] === 'website_onboarding';
    const answer = asked ? state.now : 'SCOPE_NOT_GRANTED';
    if (answer === 'never') return await new Promise<never>(() => {});
    if (answer === 'down') throw new TypeError('Failed to fetch');
    if (typeof answer === 'object') return json(answer);
    return json({ refused: true, code: answer, names: [], fixes: [] }, STATUS[answer]);
  }, realtime);
  const client = new OperationsClient({
    origin: 'http://api.test',
    businessKey: 'alpha',
    signedIn: true,
    fetch: async (url, init) => {
      const path = new URL(String(url)).pathname;
      sent.push({ path, body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown> });
      return await hosted.fetch(url, init);
    },
  });
  const asks = (): readonly Record<string, unknown>[] =>
    sent
      .filter(({ path, body }) => path.endsWith('/questionnaire/get') && 'form' in body)
      .map(({ body }) => body);
  return { client, sent, joined: hosted.joined, changed: hosted.changed, state, asks };
}

const live: Mounted[] = [];
afterEach(async () => {
  for (const page of live.splice(0)) {
    // oxlint-disable-next-line no-await-in-loop -- one act() scope at a time
    await page.unmount();
  }
});

async function opened(answer: Answer) {
  const stand = standIn(answer);
  const page = await openCard(stand, live);
  await settle();
  return { page, stand, section: () => page.host.querySelector(SECTION) };
}

/** Nothing the page holds, drawn or in its markup, names the website form or its answers. */
function noSign(page: Mounted): void {
  expect(page.find('[data-client-record] h2')?.textContent).toBe(CLIENT.name);
  expect(page.host.querySelector(SECTION)).toBeNull();
  expect(page.host.innerHTML).not.toMatch(/website.(?:answers|questionnaire|form|onboarding)/iu);
}

describe("a client's website answers on the client record", () => {
  it('shows progress by section, the submitted date and the answers in the form’s own words', async () => {
    const { section } = await opened(website(ANSWERS, [SUBMISSION]));
    const { answered, total, sections } = websiteProgress(WEBSITE_V1, ANSWERS);
    expect(answered).toBe(3);
    expect(section()?.querySelector('[data-website-progress]')?.textContent).toBe(
      `3 of ${String(total)} answered`,
    );
    const lines = [...(section()?.querySelectorAll('[data-voice-progress]') ?? [])];
    expect(lines.map((line) => line.textContent)).toEqual(
      sections.map((one) => `${one.section}: ${String(one.answered)} of ${String(one.total)}`),
    );
    expect(section()?.querySelector('[data-website-submissions]')?.textContent).toBe(
      `Submitted ${DAY.format(new Date(SUBMITTED_AT))}`,
    );
    const row = (code: string) => section()?.querySelector(`[data-question="${code}"]`);
    expect(row(PHONE.code)?.querySelector('dt')?.textContent).toBe(PHONE.prompt);
    expect(row(PHONE.code)?.querySelector('dd')?.textContent).toBe(
      '07 5555 0101; Note: Mornings only',
    );
    expect(row(DAYS.code)?.querySelector('dd')?.textContent).toBe('Monday');
    expect(row(LOGO.code)?.querySelector('dd')?.textContent).toBe(LOGO_URL);
  });

  it('says when nothing is answered, and when answers are not submitted', async () => {
    const none = await opened(website({}));
    expect(none.section()?.querySelector('[data-website-empty]')?.textContent).toBe(
      'No website answers yet.',
    );
    expect(none.section()?.querySelector('[data-website-progress], [data-question]')).toBeNull();
    const begun = await opened(website(ANSWERS));
    expect(begun.section()?.querySelector('[data-website-submissions]')?.textContent).toBe(
      'Not submitted yet.',
    );
  });

  it('shows who changed an answer and when', async () => {
    const at = '2026-12-03T01:00:00.000Z';
    const change = { from: said('07 5555 0202'), to: said('07 5555 0101'), at };
    const { section } = await opened(
      website(ANSWERS, [], { [PHONE.code]: [{ ...change, by: 'Kim Lee', byKind: 'person' }] }),
    );
    expect(section()?.querySelector('[data-answer-history] li')?.textContent).toBe(
      `07 5555 0202 to 07 5555 0101, by Kim Lee, ${WHEN.format(new Date(at))}`,
    );
  });

  it('draws nothing that could change an answer or open what the client typed, and sends one read', async () => {
    const { section, stand } = await opened(website(ANSWERS, [SUBMISSION]));
    expect(section()?.querySelector('[data-question]')).not.toBeNull();
    expect(section()?.querySelector('input, textarea, select, button, form, a')).toBeNull();
    expect(stand.asks()).toEqual([
      { clientId: CLIENT.clientId, form: 'website_onboarding', history: true },
    ]);
    expect(stand.sent.filter(({ path }) => /questionnaire\/(?!get$)/u.test(path))).toEqual([]);
  });

  it.each(['SCOPE_NOT_GRANTED', 'NOT_FOUND'] as const)(
    'a reader the server refuses (%s) sees no section and no sign of one, while the rest draws',
    async (code) => {
      const { page, stand } = await opened(code);
      expect(stand.asks()).toHaveLength(1);
      noSign(page);
    },
  );

  it('shows no sign of the section while the server has not answered', async () => {
    const { page, stand } = await opened('never');
    expect(stand.asks()).toHaveLength(1);
    noSign(page);
  });

  it('a read that does not arrive says so, and Try again draws the answers', async () => {
    const { page, section, stand } = await opened('down');
    expect(section()?.textContent).toContain('The website answers could not be read.');
    stand.state.now = website(ANSWERS);
    await page.click(`${SECTION} [data-outcome="unavailable"] button`);
    await settle();
    expect(section()?.querySelector(`[data-question="${PHONE.code}"]`)).not.toBeNull();
  });

  it('another form’s answer is not drawn as the website’s', async () => {
    const other = website(ANSWERS);
    const { section } = await opened({
      ...other,
      questionnaire: { ...other.questionnaire, form: undefined },
    });
    expect(section()?.textContent).toContain('could not be read');
    expect(section()?.querySelector('[data-question]')).toBeNull();
  });
});

/** The card over a live channel; `answers` is what the website read answers next. */
async function liveCard(first: Answer) {
  const realtime = realtimeOn();
  const stand = standIn(first, realtime.fake);
  const page = await openCard(stand, []);
  await stand.joined();
  return {
    page,
    asked: () => stand.asks().length,
    drawn: () => page.find(`${SECTION} [data-question="${PHONE.code}"] dd`)?.textContent,
    answers: async (next: Answer) => {
      stand.state.now = next;
      await stand.changed(`questionnaire:${CLIENT.clientId}`);
      await settle();
    },
    tick: async () => {
      await act(() => vi.advanceTimersByTimeAsync(FLOOR_MS));
      await settle();
    },
    end: async () => {
      await page.unmount();
      realtime.stop();
    },
  };
}

describe("a client's website answers while the record is open", () => {
  it('an answer the client saves is drawn', async () => {
    const at = await liveCard(website(ANSWERS));
    try {
      await at.answers(website({ ...ANSWERS, [PHONE.code]: said('07 5555 0303') }));
      expect(at.drawn()).toBe('07 5555 0303');
    } finally {
      await at.end();
    }
  });

  it('a right taken away removes the section, and the refused reader is not asked for again', async () => {
    const at = await liveCard(website(ANSWERS));
    try {
      expect(at.drawn()).toContain('07 5555 0101');
      await at.answers('SCOPE_NOT_GRANTED');
      noSign(at.page);
      const asked = at.asked();
      await at.answers(website(ANSWERS));
      await at.tick();
      await at.tick();
      expect(at.asked()).toBe(asked);
      noSign(at.page);
    } finally {
      await at.end();
    }
  });

  it.each(['QUOTA_EXCEEDED', 'down'] as const)('%s is asked again and passes', async (passing) => {
    const at = await liveCard(passing);
    try {
      expect(at.drawn()).toBeUndefined();
      await at.answers(website(ANSWERS));
      expect(at.drawn()).toContain('07 5555 0101');
    } finally {
      await at.end();
    }
  });
});
