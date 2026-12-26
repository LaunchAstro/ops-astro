// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
//
// No SSE route carries `questionnaire:<id>`: the remote change reaches the portal
// through the hosted Realtime mint and a broadcast (`hosted-stand-in.ts`).
import { act } from 'react';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { BrandVoiceScreen } from '../../apps/web/src/screens/brand-voice/BrandVoice.tsx';
import { FLOOR_MS } from '../../apps/web/src/data/live.ts';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { WebsiteScreen } from '../../apps/web/src/screens/website-onboarding/WebsiteScreen.tsx';
import { VOICE_V5 } from '../../packages/core-records/src/voice/index.ts';
import type { VoiceAnswers } from '../../packages/core-records/src/voice/rules.ts';
import { WEBSITE_V1 } from '../../packages/core-records/src/voice/website-definition.ts';
import { mount, settle } from '../surfaces/mount.tsx';
import { json } from './mp-2-1-support.tsx';
import type { FakeRealtime } from '../support/fake-realtime.ts';
import { hostedStandIn, realtimeOn } from '../support/hosted-stand-in.ts';

const CLIENT = '7a3c1f0e-0000-4000-8000-000000000001';
const LINE = 'q_9b3091711feb';

function questionnaire(elsewhere: string) {
  return {
    ok: true,
    questionnaire: {
      clientId: CLIENT,
      version: VOICE_V5.version,
      archived: false,
      recordId: null,
      answers: { [LINE]: { main: elsewhere, followup: '', note: '' } },
      shows: VOICE_V5.questions.map((q) => q.code),
      followups: [],
      submissions: [],
      progress: {
        sections: [],
        answered: 1,
        total: VOICE_V5.questions.length,
        required: 117,
        remaining: 116,
        ready: false,
      },
    },
  };
}

/** The portal's server; its live routes answer as a hosted deployment's (`hosted-stand-in.ts`). */
function server(realtime: FakeRealtime) {
  let reads = 0;
  let elsewhere = 'First remote answer';
  const hosted = hostedStandIn(async (url) => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith('/session/capabilities'))
      return json({ ok: true, grants: [{ collection: 'questionnaire', action: 'write' }] });
    if (!path.endsWith('/questionnaire/get')) return new Response('{}', { status: 404 });
    reads += 1;
    return await Promise.resolve(json(questionnaire(elsewhere)));
  }, realtime);
  const client = new OperationsClient({
    origin: 'http://api.test',
    businessKey: 'alpha',
    signedIn: true,
    fetch: hosted.fetch,
  });
  return {
    client,
    reads: () => reads,
    joined: hosted.joined,
    invalidate: async () => {
      elsewhere = 'Changed by another permitted viewer';
      await hosted.changed(`questionnaire:${CLIENT}`);
    },
  };
}

it('a questionnaire change re-reads the open portal while preserving its local answer and input', async () => {
  const realtime = realtimeOn();
  const api = server(realtime.fake);
  const page = await mount(
    <BrandVoiceScreen
      client={api.client}
      grantKey="alpha:client"
      clientId={CLIENT}
      storage={null}
    />,
  );
  try {
    await settle();
    await api.joined();
    await page.click('[data-voice-section="Your story and your shoot"] [data-voice-open] button');
    await settle();
    const selector = `[data-question="${LINE}"] input`;
    const input = page.host.querySelector(selector);
    expect(input).not.toBeNull();
    await page.type(selector, 'Local unsent words');
    const before = api.reads();
    await api.invalidate();
    expect(api.reads()).toBe(before + 1);
    expect(page.host.querySelector(selector)).toBe(input);
    expect((input as HTMLInputElement).value).toBe('Local unsent words');
  } finally {
    await page.unmount();
    realtime.stop();
  }
});

const codeOf = (source: string): string =>
  WEBSITE_V1.questions.find((question) => question.sourceId === source)!.code;
const PHONE = codeOf('w-facts-phone');
const facts = WEBSITE_V1.sections.find((section) => section.questionCodes.includes(PHONE))!;
const OTHER = codeOf('w-facts-public-email');
const boxOf = (code: string): string => `[data-question="${code}"] :is(input,textarea)`;
const main = (words: string) => ({ main: words, followup: '', note: '' });

/** The website form's server: its answers, each save as sent, and reads that can fail. */
// oxlint-disable-next-line max-lines-per-function -- one stand-in: its answers, saves and failing reads
function websiteServer(realtime?: FakeRealtime) {
  let answers: VoiceAnswers = {};
  let down = false;
  let reads = 0;
  let slow = Promise.resolve();
  const saves: Record<string, unknown>[] = [];
  const hosted = hostedStandIn(async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith('/session/capabilities'))
      return json({ ok: true, grants: [{ collection: 'questionnaire', action: 'write' }] });
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    if (path.endsWith('/questionnaire/answer')) {
      saves.push(body);
      answers = { ...answers, [String(body['questionCode'])]: body['value'] } as VoiceAnswers;
      return json({ ok: true, detail: {} });
    }
    if (!path.endsWith('/questionnaire/get')) return new Response('{}', { status: 404 });
    reads += 1;
    if (down) throw new TypeError('offline');
    const read = json({
      ok: true,
      questionnaire: {
        clientId: CLIENT,
        version: WEBSITE_V1.version,
        archived: false,
        answers,
        offers: {},
        submissions: [],
      },
    });
    await slow;
    return read;
  }, realtime);
  const client = new OperationsClient({
    origin: 'http://api.test',
    businessKey: 'alpha',
    signedIn: true,
    fetch: hosted.fetch,
  });
  return {
    client,
    saves,
    reads: () => reads,
    joined: hosted.joined,
    fail: (now: boolean) => {
      down = now;
    },
    /** Reads asked for from now on answer once `until` has passed, with what was so when asked. */
    slow: (until: Promise<void>) => {
      slow = until;
    },
    /** Another permitted person's saved answer; `heard` is the signal of it. */
    elsewhere: (code: string, words: string) => {
      answers = { ...answers, [code]: main(words) };
    },
    heard: async () => {
      await hosted.changed(`questionnaire:${CLIENT}`);
      await settle();
    },
  };
}

const wait = async (ms: number): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
  await settle();
};

/** The form open at the section with the phone question, over a hosted tab's live channel. */
async function websiteForm(live: boolean) {
  const realtime = realtimeOn();
  const api = websiteServer(live ? realtime.fake : undefined);
  const page = await mount(
    <WebsiteScreen
      client={api.client}
      grantKey="alpha:client"
      clientId={CLIENT}
      storage={sessionStorage}
    />,
  );
  await settle();
  await api.joined();
  await page.click(`[data-website-section="${facts.id}"] button`);
  await settle();
  const valueOf = (code: string) => page.host.querySelector<HTMLInputElement>(boxOf(code))?.value;
  const end = async () => {
    await page.unmount();
    realtime.stop();
  };
  return { api, page, valueOf, end };
}

// oxlint-disable-next-line max-lines-per-function -- the group owns the cases on one form
describe('the website form when its questionnaire changes elsewhere', () => {
  afterEach(() => sessionStorage.clear());

  it("shows a colleague's answer in the open section and keeps the one being typed", async () => {
    const { api, page, valueOf, end } = await websiteForm(true);
    try {
      await page.type(boxOf(PHONE), '07 5555 0101');
      const box = page.host.querySelector(boxOf(PHONE));
      const before = api.reads();
      api.elsewhere(PHONE, 'Theirs');
      api.elsewhere(OTHER, 'Answered elsewhere');
      await api.heard();
      expect(api.reads()).toBe(before + 1);
      expect(valueOf(OTHER)).toBe('Answered elsewhere');
      expect(valueOf(PHONE)).toBe('07 5555 0101');
      expect(page.host.querySelector(boxOf(PHONE))).toBe(box);
    } finally {
      await end();
    }
  });

  it('shows a later answer to a question this page has saved', async () => {
    const { api, page, valueOf, end } = await websiteForm(true);
    try {
      await page.type(boxOf(PHONE), '07 5555 0101');
      await wait(700);
      expect(api.saves).toHaveLength(1);
      expect(valueOf(PHONE)).toBe('07 5555 0101');
      api.elsewhere(PHONE, '07 5555 0202');
      await api.heard();
      expect(valueOf(PHONE)).toBe('07 5555 0202');
      expect(api.saves).toHaveLength(1);
    } finally {
      await end();
    }
  });

  it('keeps an answer saved while a read asked for before it is still out', async () => {
    const { api, page, valueOf, end } = await websiteForm(true);
    onTestFinished(end);
    const late = new Promise<void>((resolve) => {
      setTimeout(resolve, 5_000);
    });
    api.slow(late);
    await page.type(boxOf(PHONE), '07 5555 0101');
    await api.heard();
    await wait(700);
    expect(api.saves).toHaveLength(1);
    await wait(5_000);
    expect(valueOf(PHONE)).toBe('07 5555 0101');
  });

  it('sends nothing while its read fails, then opens the same section and saves the answer once', async () => {
    const { api, page, valueOf, end } = await websiteForm(true);
    try {
      api.fail(true);
      await page.type(boxOf(PHONE), '07 5555 0101');
      // The fallback reads at once on coming online, before the answer's save is due.
      await act(() => {
        window.dispatchEvent(new Event('online'));
      });
      await settle();
      expect(page.find('[data-outcome="unavailable"]')).not.toBeNull();
      await wait(2_000);
      expect(api.saves).toEqual([]);
      api.fail(false);
      await page.click('[data-outcome="unavailable"] button');
      await wait(700);
      expect(page.find(`[data-website-open-section="${facts.id}"]`)).not.toBeNull();
      expect(valueOf(PHONE)).toBe('07 5555 0101');
      expect(api.saves).toHaveLength(1);
      expect(api.saves[0]).toMatchObject({ questionCode: PHONE, value: main('07 5555 0101') });
    } finally {
      await end();
    }
  });

  it('reads again on the fallback where no live channel is offered', async () => {
    const { api, valueOf, end } = await websiteForm(false);
    try {
      api.elsewhere(OTHER, 'Answered elsewhere');
      await wait(FLOOR_MS);
      expect(valueOf(OTHER)).toBe('Answered elsewhere');
    } finally {
      await end();
    }
  });
});
