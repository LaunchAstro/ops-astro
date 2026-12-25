// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
//
// The whole website form uses the website counts and shows only selected days' shifts. Its
// preview opens every section without enabling answer inputs or making a command call.

import { afterEach, expect, it } from 'vitest';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import {
  useWebsiteHold,
  type WebsiteHoldOptions,
} from '../../apps/web/src/screens/website-onboarding/use-website-hold.ts';
import { WebsiteForm } from '../../apps/web/src/screens/website-onboarding/WebsiteForm.tsx';
import { WEBSITE_V1 } from '../../packages/core-records/src/voice/website-definition.ts';
import { websiteReadiness } from '../../packages/core-records/src/voice/website-rules.ts';
import type { VoiceAnswers } from '../../packages/core-records/src/voice/rules.ts';
import type { WebsiteOffer } from '../../apps/web/src/screens/website-onboarding/model.ts';
import { mount } from '../surfaces/mount.tsx';

afterEach(() => sessionStorage.clear());
/** The form over what its screen holds above the read, drawn from one good read. */
function Form(
  props: WebsiteHoldOptions & { readonly read: NonNullable<WebsiteHoldOptions['read']> },
) {
  const { client, grantKey, clientId, storage, read, writes } = props;
  const form = { client, grantKey, clientId, storage, writes, hold: useWebsiteHold(props) };
  return <WebsiteForm {...form} questionnaire={read.questionnaire} />;
}
function world(
  writes: boolean,
  answers: VoiceAnswers = {},
  offline = false,
  offers: Readonly<Record<string, WebsiteOffer>> = {},
  grantKey = 'alpha:reader-one',
) {
  const calls: unknown[] = [];
  const client = new OperationsClient({
    origin: '',
    businessKey: 'alpha',
    signedIn: true,
    fetch: (url, init) => {
      calls.push({ url: String(url), body: JSON.parse(String(init?.body)) });
      if (offline) return Promise.reject(new TypeError('offline'));
      return Promise.resolve(Response.json({ ok: true }));
    },
  });
  return {
    calls,
    page: (
      <Form
        {...{ grantKey }}
        client={client}
        clientId="client-a"
        version={WEBSITE_V1.version}
        storage={sessionStorage}
        read={{
          questionnaire: {
            clientId: 'client-a',
            version: WEBSITE_V1.version,
            archived: false,
            answers,
            offers,
            submissions: [],
          },
          asked: 0,
        }}
        writes={writes}
        reload={() => {}}
      />
    ),
  };
}
const q = (source: string) =>
  WEBSITE_V1.questions.find((question) => question.sourceId === source)!;
const READY = Object.fromEntries(
  WEBSITE_V1.questions.map((question) => [
    question.code,
    {
      main:
        question.linkHosts.length > 0
          ? 'https://harbour.sharepoint.com/files'
          : question.kind === 'tick'
            ? [question.options[0]?.code ?? 'Made up']
            : (question.options[0]?.code ?? 'Made up'),
      followup: '',
      note: '',
    },
  ]),
);

it('keeps an accepted source through section navigation and browser reload until the answer changes', async () => {
  const phone = q('w-facts-phone').code;
  const value = { main: '07 5555 0101', followup: '', note: '' };
  const w = world(true, {}, false, {
    [phone]: { code: phone, value, text: value.main, from: ['brand_voice'] },
  });
  let page = await mount(w.page);
  await page.click('[data-website-section="facts"] button');
  await page.click('[data-website-offer] button');
  expect(page.text()).toContain('Filled from your brand voice answer.');
  await page.click('[data-website-back] button');
  await page.click('[data-website-section="facts"] button');
  expect(page.text()).toContain('Filled from your brand voice answer.');
  await page.unmount();
  page = await mount(world(true, { [phone]: value }).page);
  await page.click('[data-website-section="facts"] button');
  expect(page.text()).toContain('Filled from your brand voice answer.');
  await page.type(`[data-question="${phone}"] input`, '07 5555 0102');
  expect(page.text()).not.toContain('Filled from your brand voice answer.');
});

it('a different reader inherits neither a pending answer nor its accepted source', async () => {
  const phone = q('w-facts-phone').code;
  const value = { main: '07 5555 0101', followup: '', note: '' };
  const w = world(true, {}, true, {
    [phone]: { code: phone, value, text: value.main, from: ['brand_voice'] },
  });
  let page = await mount(w.page);
  await page.click('[data-website-section="facts"] button');
  await page.click('[data-website-offer] button');
  await page.click('[data-website-back] button');
  await page.unmount();
  const next = world(true, {}, false, {}, 'alpha:reader-two');
  page = await mount(next.page);
  await page.click('[data-website-section="facts"] button');
  expect((page.find(`[data-question="${phone}"] input`) as HTMLInputElement).value).toBe('');
  expect(page.text()).not.toContain('Filled from your brand voice answer.');
  expect(next.calls).toEqual([]);
});

it('a restored pending answer stays visible after its retry succeeds', async () => {
  const phone = q('w-facts-phone').code;
  let page = await mount(world(true, {}, true).page);
  await page.click('[data-website-section="facts"] button');
  await page.type(`[data-question="${phone}"] input`, '07 5555 0101');
  await page.unmount();
  const reloaded = world(true);
  page = await mount(reloaded.page);
  await page.click('[data-website-section="facts"] button');
  expect(reloaded.calls).toHaveLength(1);
  expect((page.find(`[data-question="${phone}"] input`) as HTMLInputElement).value).toBe(
    '07 5555 0101',
  );
});

it('retries a lost submit with the same operation identity and website form', async () => {
  const w = world(true, READY, true);
  const page = await mount(w.page);
  await page.click('[data-website-submit] button');
  await page.click('[data-website-submit] button');
  const bodies = w.calls.map((call) => (call as { body: Record<string, unknown> }).body);
  expect(bodies).toHaveLength(2);
  expect(bodies[0]?.['form']).toBe('website_onboarding');
  expect(bodies[1]?.['operationId']).toBe(bodies[0]?.['operationId']);
});

it('offers eleven sections with their own minutes and the website required count', async () => {
  const w = world(true);
  const page = await mount(w.page);
  expect(page.all('[data-website-section]')).toHaveLength(11);
  for (const section of WEBSITE_V1.sections) {
    expect(page.find(`[data-website-section="${section.id}"]`)?.textContent).toContain(
      `about ${String(section.minutes)} min`,
    );
  }
  expect(page.text()).toContain(
    `Answer ${String(websiteReadiness(WEBSITE_V1, {}).remaining)} more`,
  );
  expect((page.find('[data-website-submit] button') as HTMLButtonElement).disabled).toBe(true);
});

it('never submits while a queued answer save is failing', async () => {
  const answers = READY;
  expect(websiteReadiness(WEBSITE_V1, answers).ready).toBe(true);
  const w = world(true, answers, true);
  const page = await mount(w.page);
  await page.click('[data-website-section="facts"] button');
  await page.type(`[data-question="${q('w-facts-phone').code}"] input`, '07 5555 0102');
  await page.click('[data-website-back] button');
  await page.click('[data-website-submit] button');
  expect(page.text()).toContain('Some answers are not saved.');
  expect(
    w.calls.some((call) => (call as { url: string }).url.endsWith('/questionnaire/submit')),
  ).toBe(false);
});

it('ticks individual days and offers more than one shift only for those days', async () => {
  const w = world(true);
  const page = await mount(w.page);
  const section = WEBSITE_V1.sections.find((s) =>
    s.questionCodes.includes(q('w-facts-days').code),
  )!;
  await page.click(`[data-website-section="${section.id}"] button`);
  const days = q('w-facts-days');
  await page.click(
    `[data-option="${days.options.find((o) => o.text === 'Monday')!.code}"] button[role="checkbox"]`,
  );
  await page.click(
    `[data-option="${days.options.find((o) => o.text === 'Tuesday')!.code}"] button[role="checkbox"]`,
  );
  expect(page.find(`[data-question="${q('w-facts-hours-mon').code}"]`)).not.toBeNull();
  expect(page.find(`[data-question="${q('w-facts-hours-tue').code}"]`)).not.toBeNull();
  expect(page.find(`[data-question="${q('w-facts-hours-wed').code}"]`)).toBeNull();
  const hours = `[data-question="${q('w-facts-hours-mon').code}"]`;
  const more = page.all(`${hours} button`).find((b) => b.textContent === 'Add another')!;
  expect(more).toBeDefined();
  (more as HTMLElement).dataset['addShift'] = '';
  await page.click('[data-add-shift]');
  expect(page.all(`${hours} input:not([type="checkbox"])`)).toHaveLength(4);
});

it('labels the teammate preview, holds every section input and sends no commands', async () => {
  const w = world(false);
  const page = await mount(w.page);
  expect(page.text()).toContain('Preview.');
  for (const section of WEBSITE_V1.sections) {
    // oxlint-disable-next-line no-await-in-loop -- one open section at a time
    await page.click(`[data-website-section="${section.id}"] button`);
    for (const field of page.all('input,textarea,select'))
      expect((field as HTMLInputElement).disabled).toBe(true);
    // oxlint-disable-next-line no-await-in-loop -- return before the next section opens
    await page.click('[data-website-back] button');
  }
  expect(w.calls).toEqual([]);
});
