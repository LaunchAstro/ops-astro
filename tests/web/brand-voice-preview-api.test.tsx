// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
// @database-suite invariant: A teammate's preview of a client's brand voice questionnaire: every answer box held, 'The client answers this', and no write sent.
/* oxlint-disable max-lines-per-function -- the case walks the screen in order */
//
// A teammate who may read a client's brand voice answers sees the client's own questionnaire as
// a preview: labelled "The client answers this", every answer box held, the submit held, and
// nothing sent however the boxes are pressed. Until the person's keys are known the page claims
// neither answering nor the preview. Against the real API and a fresh database; every name and
// answer is made up.

import { afterEach, describe, expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import { tia, tiaToken, useClientsWorld } from '../authority/c32-clients-world.ts';
import { freshClient } from '../records/client-record-world.ts';
import { clientPerson, grantAtClient } from '../records/brand-voice-world.ts';
import { READY_AT, fill } from '../records/brand-voice-submit-world.ts';
import type { Mounted } from '../surfaces/mount.tsx';
import {
  FIRST_SECTION,
  YES_NO,
  card,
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

const WRITES = new Set(['questionnaire.answer', 'questionnaire.submit']);

describe.skipIf(serverUrl === undefined)("a teammate's preview of a client's questionnaire", () => {
  it('draws every answer box held, says "The client answers this", and sends no write', async () => {
    const client = await freshClient('Voice Preview');
    const person = await clientPerson(client.id);
    await fill(client.id, READY_AT, person.actorId, 'Preview');
    await grantAtClient(tia, client.id, 'questionnaire', 'read');
    const on = wire();
    page = await openVoice(client.id, voiceClient(tiaToken, on));

    await until(
      'the preview is known',
      () => page?.host.querySelector('[data-voice-mode="preview"]') !== null,
    );
    expect(page.text()).toContain('The client answers this');
    expect(
      (page.host.querySelector('[data-voice-submit] button') as HTMLButtonElement | null)?.disabled,
    ).toBe(true);

    await openSection(page, FIRST_SECTION);
    const boxes = page.all(
      '[data-question] input, [data-question] textarea, [data-question] button',
    );
    expect(boxes.length).toBeGreaterThan(20);
    const live = boxes.filter(
      (box) =>
        !(box as HTMLButtonElement).disabled &&
        !box.matches(':disabled') &&
        // The note's opener only shows the note, which is itself held.
        box.closest('[data-voice-note]') === null,
    );
    expect(live.map((box) => box.outerHTML.slice(0, 80))).toEqual([]);

    for (const box of page.all(`${card(YES_NO)} [role="group"] button`)) {
      (box as HTMLButtonElement).click();
    }
    await new Promise((resolve) => {
      setTimeout(resolve, 900);
    });
    expect(on.sent.filter((call) => WRITES.has(call.name))).toEqual([]);
  });

  it("while the person's keys are still being asked, the page claims neither answering nor the preview", async () => {
    const client = await freshClient('Voice Keys Pending');
    const person = await clientPerson(client.id);
    const on = wire();
    on.holdKeys = true;
    page = await openVoice(client.id, voiceClient(person.token, on), '[data-voice-statement]');

    expect(on.sent.some((call) => call.name === 'session.capabilities')).toBe(true);
    expect(page.host.querySelector('[data-voice-mode]')).toBeNull();
    expect(page.text()).not.toContain('The client answers this');
    expect(
      (page.host.querySelector('[data-voice-submit] button') as HTMLButtonElement | null)?.disabled,
    ).toBe(true);
    expect(on.sent.filter((call) => WRITES.has(call.name))).toEqual([]);
  });
});
