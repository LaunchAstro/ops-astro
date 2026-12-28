// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
// @database-suite invariant: The brand voice questionnaire screen against the real API: a client person's Yes with its follow-up, pick, tick and scale save on their own and come back after a reload; a follow-up box shows with Yes and goes with No, its words kept.
/* oxlint-disable max-lines-per-function -- each case walks the screen in order */
//
// A client person answers their brand voice questionnaire on the screen, against the real API
// and a fresh database: a Yes with its follow-up, a pick, a tick and a point on the scale each
// save on their own, and a reload finds every one where it was left. A follow-up box appears
// with Yes and goes with No, and what was written in it is kept. Every name and answer is made
// up.

import { afterEach, describe, expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import { useClientsWorld } from '../authority/c32-clients-world.ts';
import { freshClient } from '../records/client-record-world.ts';
import { answersOf, clientPerson } from '../records/brand-voice-world.ts';
import type { Mounted } from '../surfaces/mount.tsx';
import {
  FIRST_SECTION,
  PICK,
  PICK_NOT_SURE,
  SCALE,
  TICK,
  TICK_TEAM,
  YES_NO,
  card,
  openSection,
  openVoice,
  pick,
  press,
  pressed,
  until,
  voiceClient,
  wire,
} from './brand-voice-screen-world.tsx';

useClientsWorld();

let page: Mounted | null = null;
afterEach(async () => {
  await page?.unmount();
  page = null;
  sessionStorage.clear();
});

const FOLLOWUP = `${card(YES_NO)} [data-voice-followup] textarea`;

describe.skipIf(serverUrl === undefined)("a client's brand voice questionnaire screen", () => {
  it('a client person answers a Yes with its follow-up, a pick, a tick and a scale, and finds each after a reload', async () => {
    const client = await freshClient('Voice Screen');
    const person = await clientPerson(client.id);
    page = await openVoice(client.id, voiceClient(person.token, wire()));
    expect(page.host.querySelector('[data-voice-mode="answer"]')).not.toBeNull();
    await openSection(page, FIRST_SECTION);

    await press(page, `${card(YES_NO)} [role="group"]`, 'Yes');
    await until('the follow-up box shows', () => page?.host.querySelector(FOLLOWUP) !== null);
    await page.type(FOLLOWUP, 'The back office, where client files sit.');
    await pick(page, PICK, 'Not sure');
    await page.click(`${card(TICK)} [data-option="${TICK_TEAM}"] button[role="checkbox"]`);
    await press(page, `${card(SCALE)} [role="group"]`, '4');

    await until('every answer is saved', async () => {
      const answers = (await answersOf(client.id, person.token))['answers'] as Record<
        string,
        { main: unknown; followup: string }
      >;
      return (
        answers[YES_NO]?.followup === 'The back office, where client files sit.' &&
        answers[PICK]?.main === PICK_NOT_SURE &&
        JSON.stringify(answers[TICK]?.main) === JSON.stringify([TICK_TEAM]) &&
        answers[SCALE]?.main === '4'
      );
    });

    await page.unmount();
    page = await openVoice(client.id, voiceClient(person.token, wire()));
    await openSection(page, FIRST_SECTION);
    expect(pressed(page, YES_NO, 'Yes')).toBe(true);
    expect((page.host.querySelector(FOLLOWUP) as HTMLTextAreaElement | null)?.value).toBe(
      'The back office, where client files sit.',
    );
    expect(page.host.querySelector(`${card(PICK)} .sel__value`)?.textContent).toBe('Not sure');
    expect(
      page
        .find(`${card(TICK)} [data-option="${TICK_TEAM}"] button[role="checkbox"]`)
        ?.getAttribute('aria-checked'),
    ).toBe('true');
    expect(pressed(page, SCALE, '4')).toBe(true);
  });

  it('a follow-up box appears with Yes and goes with No, and what was written in it is kept', async () => {
    const client = await freshClient('Voice Follow-up');
    const person = await clientPerson(client.id);
    page = await openVoice(client.id, voiceClient(person.token, wire()));
    await openSection(page, FIRST_SECTION);
    expect(page.host.querySelector(FOLLOWUP)).toBeNull();

    await press(page, `${card(YES_NO)} [role="group"]`, 'Yes');
    await until('the follow-up box shows', () => page?.host.querySelector(FOLLOWUP) !== null);
    await page.type(FOLLOWUP, 'The waiting room.');
    await press(page, `${card(YES_NO)} [role="group"]`, 'No');
    await until('the follow-up box goes', () => page?.host.querySelector(FOLLOWUP) === null);
    await press(page, `${card(YES_NO)} [role="group"]`, 'Yes');
    await until('the follow-up box is back', () => page?.host.querySelector(FOLLOWUP) !== null);
    expect((page.host.querySelector(FOLLOWUP) as HTMLTextAreaElement | null)?.value).toBe(
      'The waiting room.',
    );
  });
});
