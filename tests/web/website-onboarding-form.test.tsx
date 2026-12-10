// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
//
// The whole website form uses the website counts and shows only selected days' shifts. Its
// preview opens every section without enabling answer inputs or making a command call.

import { expect, it } from 'vitest';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { WebsiteForm } from '../../apps/web/src/screens/website-onboarding/WebsiteForm.tsx';
import { WEBSITE_V1 } from '../../packages/core-records/src/voice/website-definition.ts';
import { websiteReadiness } from '../../packages/core-records/src/voice/website-rules.ts';
import { mount } from '../surfaces/mount.tsx';

function world(writes: boolean) {
  const calls: unknown[] = [];
  const client = new OperationsClient({
    origin: '',
    businessKey: 'alpha',
    signedIn: true,
    fetch: (_url, init) => {
      calls.push(JSON.parse(String(init?.body)));
      return Promise.resolve(Response.json({ ok: true }));
    },
  });
  return {
    calls,
    page: (
      <WebsiteForm
        client={client}
        clientId="client-a"
        storage={sessionStorage}
        questionnaire={{
          clientId: 'client-a',
          version: WEBSITE_V1.version,
          archived: false,
          answers: {},
          offers: {},
          submissions: [],
        }}
        writes={writes}
        reload={() => {}}
      />
    ),
  };
}
const q = (source: string) =>
  WEBSITE_V1.questions.find((question) => question.sourceId === source)!;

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
