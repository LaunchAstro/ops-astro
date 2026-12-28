// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
// @database-suite invariant: A made-up client's website link, fallback, opening days with split shifts and style save through the real API and reload from the throwaway database.
/* oxlint-disable no-await-in-loop -- one screen interaction and save after another */
/* oxlint-disable no-array-callback-reference -- Mounted.find takes a selector string, not an array callback */
/* oxlint-disable max-lines-per-function -- each case walks its complete screen scenario */
//
// A made-up client's website answers travel through the real application and a throwaway
// database. Reloading reads the link, fallback, two opening days, split shift and style back.

import { afterEach, describe, expect, it } from 'vitest';
import { WebsiteScreen } from '../../apps/web/src/screens/website-onboarding/WebsiteScreen.tsx';
import type { WebsiteData } from '../../apps/web/src/screens/website-onboarding/model.ts';
import type { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { WEBSITE_V1 } from '../../packages/core-records/src/voice/website-definition.ts';
import { VOICE_V5 } from '../../packages/core-records/src/voice/definition.ts';
import { serverUrl } from '../acceptance/world.ts';
import { useClientsWorld } from '../authority/c32-clients-world.ts';
import { freshClient } from '../records/client-record-world.ts';
import { answer, clientPerson, said } from '../records/brand-voice-world.ts';
import { mount, type Mounted } from '../surfaces/mount.tsx';
import { card, pick, press, until, voiceClient, wire } from './brand-voice-screen-world.tsx';
import { field } from './brand-voice-controls-world.ts';

useClientsWorld();
let page: Mounted | null = null;
afterEach(async () => {
  await page?.unmount();
  page = null;
  sessionStorage.clear();
});
const q = (source: string) => WEBSITE_V1.questions.find((item) => item.sourceId === source)!;
async function read(client: OperationsClient, clientId: string): Promise<WebsiteData> {
  const result = await client.read<{ questionnaire: WebsiteData }>('questionnaire.get', {
    clientId,
    form: 'website_onboarding',
  });
  expect('value' in result, 'website questionnaire read answers').toBe(true);
  if (!('value' in result)) throw new Error('Website read did not answer');
  expect(
    result.value.questionnaire.version,
    'the website version, not the brand voice version',
  ).toBe(WEBSITE_V1.version);
  return result.value.questionnaire;
}
async function open(client: OperationsClient, clientId: string): Promise<Mounted> {
  await read(client, clientId);
  const mounted = await mount(
    <WebsiteScreen
      client={client}
      clientId={clientId}
      storage={sessionStorage}
      grantKey={`alpha:${clientId}`}
    />,
  );
  await until('the website form is drawn', () => mounted.find('[data-website-mode]') !== null);
  return mounted;
}
async function section(at: Mounted, source: string): Promise<void> {
  const group = WEBSITE_V1.sections.find((item) => item.questionCodes.includes(q(source).code))!;
  const button = `[data-website-section="${group.id}"] button`;
  await until(
    'all website sections are drawn after the saves finish',
    () => at.find(button) !== null,
  );
  await at.click(button);
  await until(
    'the selected website section is open',
    () => at.find(`[data-website-open-section="${group.id}"]`) !== null,
  );
}

describe.skipIf(serverUrl === undefined)('website answers on the real API', () => {
  it('offers this client’s brand voice answer explicitly and removes provenance after their edit', async () => {
    const owner = await freshClient('Harbour Lane Prefill');
    const person = await clientPerson(owner.id);
    const source = VOICE_V5.questions.find((item) => item.sourceId === 'profile-service-area')!;
    expect(
      (await answer(owner.id, source.code, said('Northern suburbs'), { token: person.token })).code,
    ).toBe('ok');
    const client = voiceClient(person.token, wire());
    const target = q('w-search-areas');
    const data = await read(client, owner.id);
    expect(data.offers?.[target.code]?.from).toContain('brand_voice');
    page = await open(client, owner.id);
    await section(page, target.sourceId);
    await page.click(`[data-website-question="${target.code}"] [data-website-offer] button`);
    const box = `${card(target.code)} :is(input,textarea)`;
    expect((page.find(box) as HTMLInputElement).value).toBe('Northern suburbs');
    expect(page.text()).toContain('Filled from your brand voice answer.');
    await page.type(box, 'Northern and western suburbs');
    expect(page.text()).not.toContain('Filled from your brand voice answer.');
    await page.click('[data-website-back] button');
    await until(
      'the changed prefill saves',
      async () =>
        (await read(client, owner.id)).answers[target.code]?.main ===
        'Northern and western suburbs',
    );
  });
  it('saves a link, fallback, individual opening days, split shifts and style, then reloads', async () => {
    const owner = await freshClient('Harbour Lane Website');
    const person = await clientPerson(owner.id);
    const client = voiceClient(person.token, wire());
    page = await open(client, owner.id);
    await section(page, 'w-facts-days');
    const days = q('w-facts-days');
    for (const day of ['Monday', 'Tuesday']) {
      await page.click(
        `${card(days.code)} [data-option="${days.options.find((o) => o.text === day)!.code}"] button[role="checkbox"]`,
      );
    }
    const mon = q('w-facts-hours-mon').code;
    const tue = q('w-facts-hours-tue').code;
    await page.type(field(mon, 'Opens 1'), '8:30am');
    await page.type(field(mon, 'Closes 1'), '12pm');
    await press(page, card(mon), 'Add another');
    await page.type(field(mon, 'Opens 2'), '1pm');
    await page.type(field(mon, 'Closes 2'), '5pm');
    await page.type(field(tue, 'Opens 1'), '9am');
    await page.type(field(tue, 'Closes 1'), '4pm');
    await page.click('[data-website-back] button');
    await section(page, 'w-link-logo');
    await page.type(`${card(q('w-link-logo').code)} input`, 'https://harbour.sharepoint.com/logo');
    expect(page.find(card(q('w-file-logo-none').code))).toBeNull();
    const style = q('w-look-style');
    await pick(page, style.code, style.options[0]!.text);
    await page.click('[data-website-back] button');
    await section(page, 'w-file-headshots-none');
    const fallback = q('w-file-headshots-none');
    const show = q('w-team-show');
    const when = fallback.visibleWhen!.main;
    const shown = show.options.find((option) =>
      (Array.isArray(when) ? when : [when]).includes(option.code),
    )!;
    await pick(page, show.code, shown.text);
    await pick(page, fallback.code, fallback.options[0]!.text);
    await page.click('[data-website-back] button');
    const expected = {
      [days.code]: [
        days.options.find((o) => o.text === 'Monday')!.code,
        days.options.find((o) => o.text === 'Tuesday')!.code,
      ],
      [mon]: ['Opens: 8:30am\nCloses: 12pm', 'Opens: 1pm\nCloses: 5pm'],
      [tue]: ['Opens: 9am\nCloses: 4pm'],
      [q('w-link-logo').code]: 'https://harbour.sharepoint.com/logo',
      [style.code]: style.options[0]!.code,
      [fallback.code]: fallback.options[0]!.code,
      [show.code]: shown.code,
    };
    await until('all website answers persist', async () => {
      const saved = (await read(client, owner.id)).answers;
      return Object.entries(expected).every(
        ([code, main]) => JSON.stringify(saved[code]?.main) === JSON.stringify(main),
      );
    });
    await page.unmount();
    page = await open(client, owner.id);
    await section(page, 'w-facts-days');
    expect((page.find(field(mon, 'Opens 2')) as HTMLInputElement).value).toBe('1pm');
    expect((page.find(field(tue, 'Closes 1')) as HTMLInputElement).value).toBe('4pm');
    await page.click('[data-website-back] button');
    await section(page, 'w-link-logo');
    expect((page.find(`${card(q('w-link-logo').code)} input`) as HTMLInputElement).value).toBe(
      'https://harbour.sharepoint.com/logo',
    );
    expect(page.find(`${card(style.code)} .sel__value`)?.textContent).toBe(style.options[0]!.text);
    await page.click('[data-website-back] button');
    await section(page, 'w-file-headshots-none');
    expect(page.find(`${card(fallback.code)} .sel__value`)?.textContent).toBe(
      fallback.options[0]!.text,
    );
  });
});
