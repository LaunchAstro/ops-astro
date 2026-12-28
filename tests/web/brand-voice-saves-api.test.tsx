// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
// @database-suite invariant: Brand voice answers saving on their own: a lost save keeps the answer in the tab and says so, the next save that lands clears both, the draft survives a reopen, and a waiting answer is sent before the section changes.
/* oxlint-disable max-lines-per-function -- each case walks the screen in order */
//
// An answer saves on its own after a pause. When the save is lost, the answer stays in this
// browser and the question says so; the next save that lands clears both, and an older save
// that lands behind a newer value leaves the newer draft alone. A waiting answer is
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
  answerSaves,
  draftsHeld,
  gate,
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

/** Waits past the save pause, so a typed value leaves the waiting list for its save. */
const pastThePause = async (): Promise<void> => {
  await new Promise((resolve) => {
    setTimeout(resolve, 900);
  });
};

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

  it('a newer answer that fails keeps its draft when the older save before it lands, and Try again sends it', async () => {
    const client = await freshClient('Voice Overlap');
    const person = await clientPerson(client.id);
    const on = wire();
    const held = gate();
    on.holdSaves = held.promise;
    page = await openVoice(client.id, voiceClient(person.token, on));
    await openSection(page, FIRST_SECTION);
    const saves = (): number => answerSaves(on);

    await page.type(BOX, 'Older');
    await until('the older save is on its way', () => saves() === 1);
    await page.type(BOX, 'Newest');
    await until('the newest value is drafted', () =>
      JSON.stringify(draftsHeld(client.id)[LINE]).includes('"Newest"'),
    );
    // Past the pause: the newest value leaves the waiting list and queues behind the older save.
    await new Promise((resolve) => {
      setTimeout(resolve, 900);
    });
    on.failSaves = true;
    on.holdSaves = null;
    held.open();
    await until('the newest save fails', () =>
      Boolean(page?.host.querySelector(`${card(LINE)} [data-save="failed"]`)),
    );
    expect(await savedLine(client.id, person.token)).toBe('Older');
    expect(draftsHeld(client.id)[LINE]).toMatchObject({ main: 'Newest' });

    on.failSaves = false;
    await page.click(`${card(LINE)} [data-save="failed"] button`);
    await until(
      'Try again saves the newest value',
      async () => (await savedLine(client.id, person.token)) === 'Newest',
    );
    await until(
      'the message goes',
      () => page?.host.querySelector(`${card(LINE)} [data-save="failed"]`) === null,
    );
    expect(draftsHeld(client.id)[LINE]).toBeUndefined();
  });

  it('typed A, then B, then A again: the first A landing leaves the last A its draft, and Try again sends it', async () => {
    const client = await freshClient('Voice A B A');
    const person = await clientPerson(client.id);
    const on = wire();
    const held = gate();
    on.holdSaves = held.promise;
    on.failSave = 3;
    page = await openVoice(client.id, voiceClient(person.token, on));
    await openSection(page, FIRST_SECTION);

    await page.type(BOX, 'Alder Street');
    await until('the first save is on its way', () => answerSaves(on) === 1);
    await page.type(BOX, 'Birch Lane');
    await pastThePause();
    await page.type(BOX, 'Alder Street');
    await pastThePause();
    on.holdSaves = null;
    held.open();
    await until('the third save fails', () =>
      Boolean(page?.host.querySelector(`${card(LINE)} [data-save="failed"]`)),
    );
    expect(answerSaves(on)).toBe(3);
    expect(await savedLine(client.id, person.token)).toBe('Birch Lane');
    expect(draftsHeld(client.id)[LINE]).toMatchObject({ main: 'Alder Street' });

    await page.click(`${card(LINE)} [data-save="failed"] button`);
    await until(
      'Try again saves the last value',
      async () => (await savedLine(client.id, person.token)) === 'Alder Street',
    );
    await until(
      'the message goes',
      () => page?.host.querySelector(`${card(LINE)} [data-save="failed"]`) === null,
    );
    expect(draftsHeld(client.id)[LINE]).toBeUndefined();
  });

  it('with no tab storage, a save that lands after a lost one clears its message', async () => {
    const client = await freshClient('Voice No Storage');
    const person = await clientPerson(client.id);
    const on = wire();
    page = await openVoice(client.id, voiceClient(person.token, on), '[data-voice-mode]', null);
    await openSection(page, FIRST_SECTION);

    on.failSaves = true;
    await page.type(BOX, 'Older');
    await until('the save fails', () =>
      Boolean(page?.host.querySelector(`${card(LINE)} [data-save="failed"]`)),
    );
    on.failSaves = false;
    await page.type(BOX, 'Newest');
    await until(
      'the newer save lands',
      async () => (await savedLine(client.id, person.token)) === 'Newest',
    );
    await until(
      'the message goes',
      () => page?.host.querySelector(`${card(LINE)} [data-save="failed"]`) === null,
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
