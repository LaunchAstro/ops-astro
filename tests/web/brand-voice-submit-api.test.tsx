// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
// @database-suite invariant: Submitting the brand voice questionnaire on screen: below 80 percent the submit waits, says how many more answers it needs and sends nothing; at 80 percent it submits and shows the day.
/* oxlint-disable max-lines-per-function -- each case walks the screen in order */
//
// Submitting from the screen. Below 80 percent answered the submit waits and says how many more
// answers it needs, and nothing is sent; at 80 percent it submits, and the page says the day it
// was submitted. Against the real API and a fresh database; every name and answer is made up.

import { afterEach, describe, expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import { useClientsWorld } from '../authority/c32-clients-world.ts';
import { freshClient } from '../records/client-record-world.ts';
import { clientPerson } from '../records/brand-voice-world.ts';
import { READY_AT, fill, submissionCount } from '../records/brand-voice-submit-world.ts';
import type { Mounted } from '../surfaces/mount.tsx';
import { openVoice, until, voiceClient, wire } from './brand-voice-screen-world.tsx';

useClientsWorld();

let page: Mounted | null = null;
afterEach(async () => {
  await page?.unmount();
  page = null;
  sessionStorage.clear();
});

const submitButton = (view: Mounted): HTMLButtonElement | null =>
  view.find('[data-voice-submit] button') as HTMLButtonElement | null;

describe.skipIf(serverUrl === undefined)(
  'submitting the brand voice questionnaire on screen',
  () => {
    it('three answers short of 80 percent, the submit waits and says three more are needed, and nothing is sent', async () => {
      const client = await freshClient('Voice Short');
      const person = await clientPerson(client.id);
      await fill(client.id, READY_AT - 3, person.actorId, 'Short');
      const on = wire();
      page = await openVoice(client.id, voiceClient(person.token, on));

      expect(
        (page.host.querySelector('[data-voice-ready]') as HTMLElement | null)?.dataset[
          'voiceReady'
        ],
      ).toBe('not-ready');
      expect(page.host.querySelector('[data-voice-ready]')?.textContent).toContain(
        'Answer 3 more questions to submit',
      );
      expect(submitButton(page)?.disabled).toBe(true);
      submitButton(page)?.click();
      expect(on.sent.some((call) => call.name === 'questionnaire.submit')).toBe(false);
      expect(await submissionCount(client.id)).toBe(0);
    });

    it('at 80 percent it submits, and the page says the day it was submitted', async () => {
      const client = await freshClient('Voice Ready');
      const person = await clientPerson(client.id);
      await fill(client.id, READY_AT, person.actorId, 'Ready');
      page = await openVoice(client.id, voiceClient(person.token, wire()));
      expect(
        (page.host.querySelector('[data-voice-ready]') as HTMLElement | null)?.dataset[
          'voiceReady'
        ],
      ).toBe('ready');
      expect(page.host.querySelector('[data-voice-submitted]')).toBeNull();

      await page.click('[data-voice-submit] button');
      await until(
        'the submitted date shows',
        () => page?.host.querySelector('[data-voice-submitted]') !== null,
      );
      const today = new Date().toLocaleDateString('en-AU', {
        day: 'numeric',
        month: 'long',
        year: 'numeric',
        timeZone: 'Australia/Brisbane',
      });
      expect(page.host.querySelector('[data-voice-submitted]')?.textContent).toContain(
        `Submitted on ${today}`,
      );
      expect(await submissionCount(client.id)).toBe(1);
    });
  },
);
