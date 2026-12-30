// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
/* oxlint-disable max-lines-per-function -- one suite, its cases in order */
//
// A client's voice page (#4207) against the real API and a fresh database. The client's own
// login is told where its pack stands, then reads the pack: thirteen parts, each opened on the
// page with the focus on its heading, and sixteen samples. The page offers no grading and sends
// no write. A teammate sees the same page as a preview. Another client's login sees nothing of
// it. Every name, answer and pack is made up.

import { afterEach, describe, expect, it } from 'vitest';
import { VoicePackScreen } from '../../apps/web/src/screens/voice-pack/VoicePack.tsx';
import type { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { serverUrl } from '../acceptance/world.ts';
import { outcome, tia, tiaToken, useClientsWorld } from '../authority/c32-clients-world.ts';
import { clientPerson, grantAtClient } from '../records/brand-voice-world.ts';
import { freshClient } from '../records/client-record-world.ts';
import {
  OK,
  handoffFingerprint,
  packBody,
  publish,
  submittedClient,
} from '../records/questionnaire-pack-world.ts';
import { mount, type Mounted } from '../surfaces/mount.tsx';
import { press, until, voiceClient, wire } from './brand-voice-screen-world.tsx';

useClientsWorld();

let page: Mounted | null = null;
afterEach(async () => {
  await page?.unmount();
  page = null;
});

const TEXT = 'A made-up line of the pack';
/** Whether the page open now draws it. */
const seen = (selector: string): boolean => (page?.all(selector) ?? []).length > 0;

async function open(clientId: string, client: OperationsClient): Promise<Mounted> {
  return await mount(
    <VoicePackScreen client={client} grantKey={`alpha:${clientId}`} clientId={clientId} />,
  );
}

async function published(name: string) {
  const client = await submittedClient(name);
  const body = packBody(client.clientId, await handoffFingerprint(client.clientId), TEXT);
  expect(outcome(await publish(body))).toEqual(OK);
  return client;
}

describe.skipIf(serverUrl === undefined)('the voice page', () => {
  it('says what happens next until a pack is published', async () => {
    const unsubmitted = await freshClient('Voice Page Unsubmitted');
    const person = await clientPerson(unsubmitted.id);
    page = await open(unsubmitted.id, voiceClient(person.token, wire()));
    await until('not submitted', () => seen('[data-voice-standing="not_submitted"]'));
    expect(page.text()).toContain('Submit those first.');
    await page.unmount();

    const waiting = await submittedClient('Voice Page Waiting');
    page = await open(waiting.clientId, voiceClient(waiting.person.token, wire()));
    await until('awaiting preparation', () => seen('[data-voice-standing="awaiting_preparation"]'));
    expect(page.text()).toContain('We have your answers and are writing it.');
  });

  it('gives the client every part and sample, one part at a time, and sends no write', async () => {
    const client = await published('Voice Page Read');
    const on = wire();
    page = await open(client.clientId, voiceClient(client.person.token, on));
    await until('the page knows its reader', () => seen('[data-voice-mode="client"]'));
    expect(page.all('[data-voice-part-card]')).toHaveLength(13);
    expect(page.all('[data-voice-samples="16"] .card')).toHaveLength(16);
    expect(page.all('input, textarea, select')).toHaveLength(0);

    await page.click('[data-voice-part-card="tone"] button');
    expect(page.find('[data-voice-part="tone"]')?.textContent).toContain(`${TEXT} tone`);
    expect(document.activeElement?.textContent).toBe('Tone and personality');
    expect(page.all('[data-voice-part-card]')).toHaveLength(0);

    await press(page, '[data-voice-part="tone"]', 'Next part');
    expect(page.find('[data-voice-part="pillars"]')).not.toBeNull();
    expect(document.activeElement?.textContent).toBe('Messaging pillars');
    await press(page, '[data-voice-part="pillars"]', 'All parts');
    expect(page.all('[data-voice-part-card]')).toHaveLength(13);

    expect(new Set(on.sent.map((call) => call.name))).toEqual(
      new Set(['voice_pack.get', 'session.capabilities']),
    );
  });

  it('shows a teammate the same page as a preview, and another client’s login none of it', async () => {
    const client = await published('Voice Page Preview');
    await grantAtClient(tia, client.clientId, 'questionnaire', 'read');
    page = await open(client.clientId, voiceClient(tiaToken, wire()));
    await until('the preview', () => seen('[data-voice-mode="preview"]'));
    expect(page.text()).toContain('The client sees this page.');
    expect(page.all('[data-voice-part-card]')).toHaveLength(13);
    await page.unmount();

    const other = await submittedClient('Voice Page Other');
    const on = wire();
    page = await open(client.clientId, voiceClient(other.person.token, on));
    await until('its answer', () => on.sent.some((call) => call.name === 'voice_pack.get'));
    await until('the refusal is drawn', () => seen('[data-outcome]:not([data-outcome="loading"])'));
    expect(page.find('[data-screen="voice-pack"]')).toBeNull();
    expect(page.text()).not.toContain(TEXT);
  });
});
