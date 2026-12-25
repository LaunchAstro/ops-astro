// SPDX-License-Identifier: AGPL-3.0-only
//
// The website form's screen over a stand-in of the operation register: a known operation id is
// answered with what it first answered, a new one is new work. Reads can fail and answer late,
// and each write's fate is set before it is sent. The caller fakes the timers.

import { act } from 'react';
import { expect, vi } from 'vitest';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import type { WebsiteOffer } from '../../apps/web/src/screens/website-onboarding/model.ts';
import { WebsiteScreen } from '../../apps/web/src/screens/website-onboarding/WebsiteScreen.tsx';
import type { VoiceAnswer, VoiceAnswers } from '../../packages/core-records/src/voice/rules.ts';
import { WEBSITE_V1 } from '../../packages/core-records/src/voice/website-definition.ts';
import { mount, settle, type Mounted } from '../surfaces/mount.tsx';
import { json } from './mp-2-1-support.tsx';

const CLIENT = '7a3c1f0e-0000-4000-8000-000000000001';
const AT = '2026-12-26T00:00:00.000Z';
const SUBMIT = '[data-website-submit] button';
const AWAY = '[data-outcome="unavailable"]';

export const said = (main: VoiceAnswer['main']): VoiceAnswer => ({ main, followup: '', note: '' });
export const codeOf = (source: string): string =>
  WEBSITE_V1.questions.find((each) => each.sourceId === source)!.code;
export const PHONE = codeOf('w-facts-phone');
const FACTS = WEBSITE_V1.sections.find((each) => each.questionCodes.includes(PHONE))!.id;
export const BOX = `[data-question="${PHONE}"] input`;
/** Opens the section with the phone question from the overview. */
export const OPEN = `[data-website-section="${FACTS}"] button`;

/** Every question answered, so the form may be submitted. */
const READY: VoiceAnswers = Object.fromEntries(
  WEBSITE_V1.questions.map(({ code, kind, options, linkHosts }) => {
    const main = options[0]?.code ?? 'Made up';
    if (linkHosts.length > 0) return [code, said('https://harbour.sharepoint.com/files')];
    return [code, kind === 'tick' ? said([main]) : said(main)];
  }),
);

/** What becomes of a write: done and said, done and its answer lost, too busy, or done later. */
type Fate = 'done' | 'lost' | 'busy' | Promise<void>;
interface Sent {
  readonly path: 'answer' | 'submit';
  readonly operationId: string;
  readonly questionCode?: string;
  readonly value?: VoiceAnswer;
}

// oxlint-disable-next-line max-lines-per-function -- one stand-in: the register, the form's rows and its reads
function server() {
  const sent: Sent[] = [];
  const known = new Set<string>();
  // Reads answer once `reading` has passed.
  const reading = Promise.resolve();
  const offers: Readonly<Record<string, WebsiteOffer>> = {};
  const state = { answers: READY, offers, submissions: 0, archived: false, down: false, reading };
  const fates: Fate[] = [];
  const work = ({ path, operationId, questionCode, value }: Sent): void => {
    if (known.has(operationId)) return;
    known.add(operationId);
    if (path === 'submit') state.submissions += 1;
    else state.answers = { ...state.answers, [questionCode!]: value! };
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
    offers: state.offers,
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
  /** Somebody else's saved answers. */
  const elsewhere = (answers: VoiceAnswers) => {
    state.answers = { ...state.answers, ...answers };
  };
  return { client, sent, state, ids, next, elsewhere };
}

export const wait = async (ms: number): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
  await settle();
};

const nothing = (): void => {};
/** A write held on its way until `land`. */
export function held() {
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

export async function form(storage: Storage | null = sessionStorage, api = server()) {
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

export const press = async (page: Mounted): Promise<void> => {
  await page.click(SUBMIT);
  await wait(0);
};
export const boxOf = (page: Mounted): string | undefined =>
  page.host.querySelector<HTMLInputElement>(BOX)?.value;
