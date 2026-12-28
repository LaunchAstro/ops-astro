// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
// @database-suite invariant: The brand voice questionnaire's richer choices against the real API: a priority built from earlier ticks, an exclusive tick saved once, paragraph columns, the searchable dropdown and the website words each save and read back.
/* oxlint-disable max-lines-per-function -- each case walks the screen in order */
//
// A client person answers the questionnaire's richer choices on the screen, against the real
// API and a fresh database: the priority built from earlier ticks, an exclusive tick, the
// paragraph columns, the searchable dropdown and the website words. Each saves and a reload
// reads it back. Every name and answer is made up.

import { afterEach, describe, expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import { useClientsWorld } from '../authority/c32-clients-world.ts';
import { freshClient } from '../records/client-record-world.ts';
import { answersOf, clientPerson } from '../records/brand-voice-world.ts';
import type { Mounted } from '../surfaces/mount.tsx';
import {
  INDUSTRY,
  INDUSTRY_BUILDING,
  PARAGRAPH,
  PARAGRAPH_CALM,
  PASTE,
  PEOPLE,
  PEOPLE_NOBODY,
  PEOPLE_OWNER,
  PEOPLE_TEAM,
  PRIORITY,
  PRIORITY_REPLIES,
  REASONS,
  REASON_LOCATION,
  REASON_REPLIES,
  SELL,
  SOUND,
  STORY,
  WEBSITE,
  chosen,
  field,
  offered,
  tick,
  ticked,
} from './brand-voice-controls-world.ts';
import {
  answerSaves,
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

type Saved = Record<string, { main: unknown; followup: string } | undefined>;
const saved = async (clientId: string, token: string): Promise<Saved> =>
  (await answersOf(clientId, token))['answers'] as Saved;

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

const settle = async (ms: number): Promise<void> => {
  const end = Date.now() + ms;
  await until(`${String(ms)} ms pass`, () => Date.now() >= end, ms + 1000);
};

describe.skipIf(serverUrl === undefined)("the questionnaire's richer choices on the screen", () => {
  it('the priority offers exactly the reasons ticked earlier, and drops one when its tick goes while the kept answer stays', async () => {
    const client = await freshClient('Voice Priority');
    const person = await clientPerson(client.id);
    page = await openVoice(client.id, voiceClient(person.token, wire()));
    await openSection(page, SOUND);

    expect(page.find(`${card(PRIORITY)} .sel__btn`)).toBeNull();
    await tick(page, REASONS, REASON_LOCATION);
    await tick(page, REASONS, REASON_REPLIES);
    expect(await offered(page, PRIORITY)).toEqual(['Location', 'Fast replies']);
    await pick(page, PRIORITY, 'Fast replies');
    await until(
      'the priority is saved',
      async () => (await saved(client.id, person.token))[PRIORITY]?.main === PRIORITY_REPLIES,
    );

    await tick(page, REASONS, REASON_REPLIES);
    await until('the untick is saved', async () =>
      same((await saved(client.id, person.token))[REASONS]?.main, [REASON_LOCATION]),
    );
    expect(await offered(page, PRIORITY)).toEqual(['Location']);
    expect(page.find(`${card(PRIORITY)} [data-voice-retained]`)?.textContent).toContain(
      'Fast replies',
    );
    expect((await saved(client.id, person.token))[PRIORITY]?.main).toBe(PRIORITY_REPLIES);
  });

  it('choosing an exclusive option clears the other ticks and saves once', async () => {
    const client = await freshClient('Voice Exclusive');
    const person = await clientPerson(client.id);
    const on = wire();
    page = await openVoice(client.id, voiceClient(person.token, on));
    await openSection(page, STORY);

    await tick(page, PEOPLE, PEOPLE_OWNER);
    await tick(page, PEOPLE, PEOPLE_TEAM);
    await until('both ticks are saved', async () =>
      same((await saved(client.id, person.token))[PEOPLE]?.main, [PEOPLE_OWNER, PEOPLE_TEAM]),
    );
    const before = answerSaves(on);

    await tick(page, PEOPLE, PEOPLE_NOBODY);
    expect(ticked(page, PEOPLE, PEOPLE_OWNER)).toBe(false);
    expect(ticked(page, PEOPLE, PEOPLE_TEAM)).toBe(false);
    expect(ticked(page, PEOPLE, PEOPLE_NOBODY)).toBe(true);
    await until('the exclusive tick is saved', async () =>
      same((await saved(client.id, person.token))[PEOPLE]?.main, [PEOPLE_NOBODY]),
    );
    await settle(1500);
    expect(answerSaves(on) - before).toBe(1);
  });

  it('the paragraph columns show each sample paragraph, and the one chosen saves and reads back', async () => {
    const client = await freshClient('Voice Paragraphs');
    const person = await clientPerson(client.id);
    page = await openVoice(client.id, voiceClient(person.token, wire()));
    await openSection(page, SOUND);

    const columns = page.all(`${card(PARAGRAPH)} [data-voice-paragraph]`);
    expect(columns.map((node) => node.querySelector('strong')?.textContent)).toEqual([
      'Warm and plain',
      'Calm and precise',
      'Confident and direct',
    ]);
    await pick(page, PARAGRAPH, 'Calm and precise');
    await until(
      'the choice is saved',
      async () => (await saved(client.id, person.token))[PARAGRAPH]?.main === PARAGRAPH_CALM,
    );

    await page.unmount();
    page = await openVoice(client.id, voiceClient(person.token, wire()));
    await openSection(page, SOUND);
    expect(chosen(page, PARAGRAPH)).toBe('Calm and precise');
  });

  it('the searchable dropdown narrows its choices as the person types, and the one chosen saves and reads back', async () => {
    const client = await freshClient('Voice Searchable');
    const person = await clientPerson(client.id);
    page = await openVoice(client.id, voiceClient(person.token, wire()));
    await openSection(page, SELL);

    expect((await offered(page, INDUSTRY)).length).toBe(23);
    await page.type(`${card(INDUSTRY)} input[type="search"]`, 'constr');
    expect(await offered(page, INDUSTRY)).toEqual(['Building and construction', 'Other']);
    await pick(page, INDUSTRY, 'Building and construction');
    await until(
      'the choice is saved',
      async () => (await saved(client.id, person.token))[INDUSTRY]?.main === INDUSTRY_BUILDING,
    );

    await page.unmount();
    page = await openVoice(client.id, voiceClient(person.token, wire()));
    await openSection(page, SELL);
    expect(chosen(page, INDUSTRY)).toBe('Building and construction');
  });

  it('website words: Yes opens the page address and the words, they save as one detail, and No hides them while the detail is kept', async () => {
    const client = await freshClient('Voice Website Words');
    const person = await clientPerson(client.id);
    page = await openVoice(client.id, voiceClient(person.token, wire()));
    await openSection(page, PASTE);

    expect(page.host.querySelector(field(WEBSITE, 'Page URL'))).toBeNull();
    await press(page, `${card(WEBSITE)} [role="group"]`, 'Yes');
    await page.type(field(WEBSITE, 'Page URL'), 'https://example.test/about');
    await page.type(field(WEBSITE, 'Words to change'), 'world-class\nsynergy');
    const detail = 'Page URL: https://example.test/about\nWords to change:\nworld-class\nsynergy';
    await until('the words are saved', async () => {
      const answer = (await saved(client.id, person.token))[WEBSITE];
      return answer?.main === 'Yes' && answer.followup === detail;
    });

    await press(page, `${card(WEBSITE)} [role="group"]`, 'No');
    expect(page.host.querySelector(field(WEBSITE, 'Page URL'))).toBeNull();
    await until(
      'the No is saved',
      async () => (await saved(client.id, person.token))[WEBSITE]?.main === 'No',
    );
    expect((await saved(client.id, person.token))[WEBSITE]?.followup).toBe(detail);

    await page.unmount();
    page = await openVoice(client.id, voiceClient(person.token, wire()));
    await openSection(page, PASTE);
    expect(pressed(page, WEBSITE, 'No')).toBe(true);
    expect(page.find(`${card(WEBSITE)} [data-voice-retained]`)?.textContent).toContain(
      'world-class',
    );
    await press(page, `${card(WEBSITE)} [role="group"]`, 'Yes');
    expect(
      (page.host.querySelector(field(WEBSITE, 'Page URL')) as HTMLInputElement | null)?.value,
    ).toBe('https://example.test/about');
  });
});
