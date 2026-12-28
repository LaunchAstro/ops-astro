// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
// @database-suite invariant: The brand voice questionnaire's row answers against the real API: repeatable text, repeatable fields and repeatable lines each save, a row added or removed saves, and a reload reads them back.
/* oxlint-disable max-lines-per-function -- each case walks the screen in order */
//
// A client person fills in the questionnaire's row answers on the screen, against the real API
// and a fresh database: repeatable text (one offer per row), repeatable fields (an offer and
// its price per row) and repeatable lines (one organisation per line). Adding a row and
// removing one each save, and a reload reads back what was saved. Every name and answer is
// made up.

import { act } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import { useClientsWorld } from '../authority/c32-clients-world.ts';
import { freshClient } from '../records/client-record-world.ts';
import { answersOf, clientPerson } from '../records/brand-voice-world.ts';
import type { Mounted } from '../surfaces/mount.tsx';
import {
  ADMIRED,
  OFFERS,
  PASTE,
  PRICES,
  SELL,
  STORY,
  field,
} from './brand-voice-controls-world.ts';
import {
  card,
  openSection,
  openVoice,
  press,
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

/** The saved main of one question, read back through `questionnaire.get`. */
async function savedMain(clientId: string, token: string, code: string): Promise<unknown> {
  const answers = (await answersOf(clientId, token))['answers'] as Record<
    string,
    { main: unknown } | undefined
  >;
  return answers[code]?.main;
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

async function removeRow(at: Mounted, code: string, row: number): Promise<void> {
  const button = at
    .all(`${card(code)} [data-voice-row="${String(row)}"] button`)
    .find((node) => node.textContent?.startsWith('Remove'));
  expect(button, `${code} row ${String(row)} remove`).toBeInstanceOf(HTMLButtonElement);
  await act(() => {
    (button as HTMLButtonElement).click();
  });
}

describe.skipIf(serverUrl === undefined)("the questionnaire's row answers on the screen", () => {
  it('repeatable text: each offer in its own row saves, adding and removing a row saves, and a reload reads them back', async () => {
    const client = await freshClient('Voice Rows Text');
    const person = await clientPerson(client.id);
    page = await openVoice(client.id, voiceClient(person.token, wire()));
    await openSection(page, STORY);

    await page.type(field(OFFERS, 'Entry 1'), 'Family portraits');
    await press(page, card(OFFERS), 'Add another');
    await page.type(field(OFFERS, 'Entry 2'), 'Shopfront photos');
    await until('both rows are saved', async () =>
      same(await savedMain(client.id, person.token, OFFERS), [
        'Family portraits',
        'Shopfront photos',
      ]),
    );

    await removeRow(page, OFFERS, 0);
    await until('the removal is saved', async () =>
      same(await savedMain(client.id, person.token, OFFERS), ['Shopfront photos']),
    );

    await page.unmount();
    page = await openVoice(client.id, voiceClient(person.token, wire()));
    await openSection(page, STORY);
    expect(
      (page.host.querySelector(field(OFFERS, 'Entry 1')) as HTMLTextAreaElement | null)?.value,
    ).toBe('Shopfront photos');
    expect(page.host.querySelector(field(OFFERS, 'Entry 2'))).toBeNull();
  });

  it('repeatable fields: an offer and its price per row save as labelled rows, a second row and a removal save, and a reload reads them back', async () => {
    const client = await freshClient('Voice Rows Fields');
    const person = await clientPerson(client.id);
    page = await openVoice(client.id, voiceClient(person.token, wire()));
    await openSection(page, SELL);

    await page.type(field(PRICES, 'Offer 1'), 'Half-day shoot');
    await page.type(field(PRICES, 'Price or range 1'), '$900');
    await press(page, card(PRICES), 'Add another');
    await page.type(field(PRICES, 'Offer 2'), 'Headshots \\ portraits');
    await page.type(field(PRICES, 'Price or range 2'), 'From $60 each');
    await until('both rows are saved', async () =>
      same(await savedMain(client.id, person.token, PRICES), [
        'Offer: Half-day shoot\nPrice or range: $900',
        'Offer: Headshots \\\\ portraits\nPrice or range: From $60 each',
      ]),
    );

    await removeRow(page, PRICES, 0);
    await until('the removal is saved', async () =>
      same(await savedMain(client.id, person.token, PRICES), [
        'Offer: Headshots \\\\ portraits\nPrice or range: From $60 each',
      ]),
    );

    await page.unmount();
    page = await openVoice(client.id, voiceClient(person.token, wire()));
    await openSection(page, SELL);
    expect(
      (page.host.querySelector(field(PRICES, 'Offer 1')) as HTMLInputElement | null)?.value,
    ).toBe('Headshots \\ portraits');
    expect(
      (page.host.querySelector(field(PRICES, 'Price or range 1')) as HTMLInputElement | null)
        ?.value,
    ).toBe('From $60 each');
    expect(page.host.querySelector(field(PRICES, 'Offer 2'))).toBeNull();
  });

  it('repeatable lines: a new line appears as the person types, the lines save as one answer, a removal saves, and a reload reads them back', async () => {
    const client = await freshClient('Voice Rows Lines');
    const person = await clientPerson(client.id);
    page = await openVoice(client.id, voiceClient(person.token, wire()));
    await openSection(page, PASTE);

    const label = 'Organisation name or website URL';
    expect(page.host.querySelector(field(ADMIRED, `${label} 2`))).toBeNull();
    await page.type(field(ADMIRED, `${label} 1`), 'Harbour Lane Bakery');
    await until(
      'a new line appears',
      () => page?.host.querySelector(field(ADMIRED, `${label} 2`)) !== null,
    );
    await page.type(field(ADMIRED, `${label} 2`), 'example.test');
    await until('both lines are saved', async () =>
      same(await savedMain(client.id, person.token, ADMIRED), 'Harbour Lane Bakery\nexample.test'),
    );

    await removeRow(page, ADMIRED, 0);
    await until('the removal is saved', async () =>
      same(await savedMain(client.id, person.token, ADMIRED), 'example.test'),
    );

    await page.unmount();
    page = await openVoice(client.id, voiceClient(person.token, wire()));
    await openSection(page, PASTE);
    expect(
      (page.host.querySelector(field(ADMIRED, `${label} 1`)) as HTMLInputElement | null)?.value,
    ).toBe('example.test');
    expect(
      (page.host.querySelector(field(ADMIRED, `${label} 2`)) as HTMLInputElement | null)?.value,
    ).toBe('');
  });
});
