// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
/* oxlint-disable max-lines-per-function -- each case walks the screen in order */
//
// An answer saves on its own after a pause. When the save is lost, the answer stays in this
// browser and the question says so; the next save that lands clears both. A waiting answer is
// sent before the section changes, not left to its timer. Against the real API and a fresh
// database; every name and answer is made up.

import { afterEach, describe, expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import { useClientsWorld } from '../authority/c32-clients-world.ts';
import { freshClient } from '../records/client-record-world.ts';
import { answersOf, clientPerson } from '../records/brand-voice-world.ts';
import type { Mounted } from '../surfaces/mount.tsx';
import {
  FIRST_SECTION,
  LINE,
  card,
  draftsHeld,
  openSection,
  openVoice,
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

const BOX = `${card(LINE)} input`;

const savedLine = async (clientId: string, token: string): Promise<unknown> =>
  ((await answersOf(clientId, token))['answers'] as Record<string, { main: unknown }>)[LINE]?.main;

describe.skipIf(serverUrl === undefined)('brand voice answers saving on their own', () => {
  it('a lost save keeps the answer in this browser and says so, and the next save that lands clears it', async () => {
    const client = await freshClient('Voice Lost Save');
    const person = await clientPerson(client.id);
    const on = wire();
    page = await openVoice(client.id, voiceClient(person.token, on));
    await openSection(page, FIRST_SECTION);

    on.failSaves = true;
    await page.type(BOX, 'Harbour Dental');
    await until('the question says the save failed', () =>
      Boolean(page?.host.querySelector(`${card(LINE)} [data-save="failed"]`)),
    );
    expect(page.host.querySelector(`${card(LINE)} [data-save="failed"]`)?.textContent).toContain(
      'Your answer remains in this browser',
    );
    expect(draftsHeld(client.id)[LINE]).toMatchObject({ main: 'Harbour Dental' });
    expect(await savedLine(client.id, person.token)).toBeUndefined();

    on.failSaves = false;
    await page.type(BOX, 'Harbour Dental Co');
    await until(
      'the save lands',
      async () => (await savedLine(client.id, person.token)) === 'Harbour Dental Co',
    );
    await until(
      'the message goes',
      () => page?.host.querySelector(`${card(LINE)} [data-save="failed"]`) === null,
    );
    expect(draftsHeld(client.id)[LINE]).toBeUndefined();
  });

  it('a draft left by a lost save is still there, and still said, when the page is opened again', async () => {
    const client = await freshClient('Voice Kept Draft');
    const person = await clientPerson(client.id);
    const on = wire();
    page = await openVoice(client.id, voiceClient(person.token, on));
    await openSection(page, FIRST_SECTION);
    on.failSaves = true;
    await page.type(BOX, 'Seaside Physio');
    await until('the save fails', () =>
      Boolean(page?.host.querySelector(`${card(LINE)} [data-save="failed"]`)),
    );
    await page.unmount();

    page = await openVoice(client.id, voiceClient(person.token, wire()));
    await openSection(page, FIRST_SECTION);
    expect((page.host.querySelector(BOX) as HTMLInputElement | null)?.value).toBe('Seaside Physio');
    expect(page.host.querySelector(`${card(LINE)} [data-save="failed"]`)?.textContent).toContain(
      'Your answer remains in this browser',
    );
  });

  it('an answer still waiting for its pause is sent before the section changes', async () => {
    const client = await freshClient('Voice Flush');
    const person = await clientPerson(client.id);
    const on = wire();
    page = await openVoice(client.id, voiceClient(person.token, on));
    await openSection(page, FIRST_SECTION);

    await page.type(BOX, 'Northside Plumbing');
    const typed = Date.now();
    await page.click('[data-voice-back] button');
    await until(
      'the sections are back',
      () => page?.host.querySelector('[data-voice-section]') !== null,
    );
    const save = on.sent.find((call) => call.name === 'questionnaire.answer');
    expect(save, 'the answer was sent before the sections drew').toBeDefined();
    // Sent by the section change, not by the 650 ms pause.
    expect((save?.at ?? Infinity) - typed).toBeLessThan(500);
    expect(await savedLine(client.id, person.token)).toBe('Northside Plumbing');
  });
});
