// SPDX-License-Identifier: AGPL-3.0-only
//
// The brand voice questionnaire screen mounted against the real API and a fresh database: the
// C32 clients world (`tests/authority/c32-clients-world.ts`), a made-up client, and a caller's
// own bearer. The wire passes every call to the in-process app and notes each one by name and
// time; a save can be made to fail as a lost network would fail it. The tab's storage is the
// document's own `sessionStorage`. Every name and answer is made up.

import { act } from 'react';
import { expect } from 'vitest';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { BrandVoiceScreen } from '../../apps/web/src/screens/brand-voice/BrandVoice.tsx';
import { voiceDraftKey } from '../../apps/web/src/session/token.ts';
import { harness } from '../authority/c32-clients-world.ts';
import { mount, type Mounted } from '../surfaces/mount.tsx';

/** The first section, and in it a question of each kind the screen draws. */
export const FIRST_SECTION = 'Your story and your shoot';
export const YES_NO = 'q_358ebad9bb6a';
export const PICK = 'q_2f6638f460a7';
export const PICK_NOT_SURE = 'opt_e6e9a4be505e';
export const TICK = 'q_7ae636034949';
export const TICK_TEAM = 'opt_208e4585b6c5';
export const SCALE = 'q_5ff15c0dfb3e';
export const LINE = 'q_9b3091711feb';

/** One call the screen made: the operation, from its address, and when. */
export interface Sent {
  readonly name: string;
  readonly at: number;
}

export interface Wire {
  readonly sent: Sent[];
  /** While true, every answer save is lost on the way, as a dropped connection loses it. */
  failSaves: boolean;
  /** While true, the session's keys are asked and never answered, as a slow connection leaves them. */
  holdKeys: boolean;
  /** While set, an answer save that gets this far waits for it before it reaches the server. */
  holdSaves: Promise<void> | null;
  /** The one answer save, counted from 1, that is lost on the way; null loses none. */
  failSave: number | null;
}

export const wire = (): Wire => ({
  sent: [],
  failSaves: false,
  holdKeys: false,
  holdSaves: null,
  failSave: null,
});

/** How many answer saves `on` has sent. */
export const answerSaves = (on: Wire): number =>
  on.sent.filter((call) => call.name === 'questionnaire.answer').length;

/** A gate shut until `open` is called: hand `promise` to `holdSaves`. */
export function gate(): { readonly promise: Promise<void>; readonly open: () => void } {
  const opens: (() => void)[] = [];
  const promise = new Promise<void>((resolve) => {
    opens.push(resolve);
  });
  return {
    promise,
    open: () => {
      for (const open of opens) open();
    },
  };
}

/** An operations client speaking as `token`, through the in-process app. */
export function voiceClient(token: string, on: Wire): OperationsClient {
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = String(input);
    const path = url.slice(url.indexOf('/api/'));
    const name = path.split('/').slice(-2).join('.');
    on.sent.push({ name, at: Date.now() });
    if (on.failSaves && name === 'questionnaire.answer') throw new TypeError('Failed to fetch');
    if (name === 'questionnaire.answer' && answerSaves(on) === on.failSave) {
      throw new TypeError('Failed to fetch');
    }
    if (on.holdKeys && name === 'session.capabilities') return await new Promise<never>(() => {});
    if (on.holdSaves !== null && name === 'questionnaire.answer') await on.holdSaves;
    return await harness.world.api.fetch(
      new Request(`http://api.test${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: typeof init?.body === 'string' ? init.body : null,
      }),
    );
  };
  return new OperationsClient({ origin: '', businessKey: 'alpha', signedIn: true, fetch });
}

/** Waits, a tick at a time, until `check` holds; fails naming `what` when it never does. */
export async function until(
  what: string,
  check: () => boolean | Promise<boolean>,
  ms = 10_000,
): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    // oxlint-disable-next-line no-await-in-loop -- one look after another until it holds
    if (await check()) return;
    // oxlint-disable-next-line no-await-in-loop -- a tick for the page between looks
    await act(async () => {
      await new Promise((resolve) => {
        setTimeout(resolve, 40);
      });
    });
  }
  throw new Error(`never: ${what}`);
}

/**
 * The screen for one client, read and drawn: drawn when `drawn` shows, its mode by default. Its
 * drafts go to `storage`, the document's own tab storage unless a test passes none.
 */
export async function openVoice(
  clientId: string,
  client: OperationsClient,
  drawn = '[data-voice-mode]',
  storage: Storage | null = sessionStorage,
): Promise<Mounted> {
  const page = await mount(
    <BrandVoiceScreen
      client={client}
      grantKey={`alpha:${clientId}`}
      clientId={clientId}
      storage={storage}
    />,
  );
  await until('the questionnaire is drawn', () => page.host.querySelector(drawn) !== null);
  return page;
}

/** Presses a button by its words, inside `scope`. */
export async function press(page: Mounted, scope: string, words: string): Promise<void> {
  const button = page.all(`${scope} button`).find((node) => node.textContent?.trim() === words);
  expect(button, `${scope}: ${words}`).toBeInstanceOf(HTMLButtonElement);
  await act(() => {
    (button as HTMLButtonElement).click();
  });
}

export async function openSection(page: Mounted, title: string): Promise<void> {
  await page.click(`[data-voice-section="${title}"] [data-voice-open] button`);
  await until(
    `${title} is open`,
    () => page.host.querySelector(`[data-voice-open-section="${title}"]`) !== null,
  );
}

/** The question's card. */
export const card = (code: string): string => `[data-question="${code}"]`;

/** The option a select offers, chosen by its words. */
export async function pick(page: Mounted, code: string, words: string): Promise<void> {
  await page.click(`${card(code)} .sel__btn`);
  const option = page
    .all(`${card(code)} li[role="option"]`)
    .find((node) => node.textContent?.trim() === words);
  expect(option, words).toBeDefined();
  await act(() => {
    (option as HTMLElement).click();
  });
}

/** Whether the button with these words in the question's group is pressed. */
export const pressed = (page: Mounted, code: string, words: string): boolean =>
  page
    .all(`${card(code)} [role="group"] button`)
    .some((node) => node.textContent === words && node.getAttribute('aria-pressed') === 'true');

/** What this tab holds as unsaved answers for the client. */
export const draftsHeld = (clientId: string): Record<string, unknown> => {
  const raw = sessionStorage.getItem(voiceDraftKey('alpha'));
  const all = raw === null ? {} : (JSON.parse(raw) as Record<string, Record<string, unknown>>);
  return (all['clients']?.[clientId] as Record<string, unknown> | undefined) ?? {};
};
