// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
/* oxlint-disable max-lines-per-function -- one suite on one world, its cases in order */
//
// Who sees a client's website answers on the client's record (#3911), against the real API and a
// fresh database: two clients of one business and one of another, each with a phone number of its
// own as a canary. A teammate granted the questionnaire at one client sees that client's answers,
// progress and submitted date, and no other's. A teammate granted it nowhere, or at another client
// alone, and a client of another business, draw nothing at all: not a heading, not an empty
// section. Every name and answer is made up.

import { randomUUID } from 'node:crypto';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { WebsiteSection } from '../../apps/web/src/screens/clients/website-section.tsx';
import { serverUrl } from '../acceptance/world.ts';
import {
  harness,
  outcome,
  tia,
  tiaToken,
  useClientsWorld,
} from '../authority/c32-clients-world.ts';
import { clientPerson, grantAtClient, said } from '../records/brand-voice-world.ts';
import { freshClient } from '../records/client-record-world.ts';
import { PHONE, meetRequired, webAnswer, webSubmit } from '../records/website-onboarding-world.ts';
import { mount, settle, type Mounted } from '../surfaces/mount.tsx';
import { until, voiceClient, wire } from './brand-voice-screen-world.tsx';

useClientsWorld();

let page: Mounted | null = null;
afterEach(async () => {
  await page?.unmount();
  page = null;
});

interface Side {
  readonly id: string;
  readonly canary: string;
}

/** A client whose own person has answered the website form, the phone number its canary. */
async function answered(key: 'alpha' | 'bravo', submitted = false): Promise<Side> {
  const owner = key === 'alpha' ? harness.world.ada.token : harness.world.bea.token;
  const { id } = await freshClient(`Website Card ${key}`, owner, key);
  const person = await clientPerson(id, ['read', 'write'], key);
  const as = { token: person.token, key };
  const canary = `CANARY-card-${key}-${randomUUID().slice(0, 8)}`;
  const ok = { status: 200, code: 'ok' };
  expect(outcome(await webAnswer(id, PHONE, said(canary), as))).toEqual(ok);
  if (submitted) {
    await meetRequired(id, as, [PHONE]);
    expect(outcome(await webSubmit(id, as))).toEqual(ok);
  }
  return { id, canary };
}

/** The section as a teammate of alpha opens it for `clientId`, once its read has been answered. */
async function openedBy(token: string, clientId: string): Promise<Mounted> {
  const on = wire();
  let answers = 0;
  const client = voiceClient(token, on);
  const read = client.read.bind(client);
  client.read = (async (...args: Parameters<typeof read>) => {
    const answer = await read(...args);
    answers += 1;
    return answer;
  }) as typeof client.read;
  const mounted = await mount(
    <WebsiteSection client={client} grantKey={`alpha:${clientId}`} clientId={clientId} />,
  );
  await until('the server has answered the read', () => answers > 0);
  // The answer reaches the page a turn after the call returns.
  await settle();
  expect(on.sent.filter(({ name }) => name === 'questionnaire.get')).toHaveLength(1);
  return mounted;
}

describe.skipIf(serverUrl === undefined)("a client's website answers on the record", () => {
  let mine: Side;
  let other: Side;
  let foreign: Side;

  beforeAll(async () => {
    if (serverUrl === undefined) return;
    mine = await answered('alpha', true);
    other = await answered('alpha');
    foreign = await answered('bravo');
  }, 120_000);

  it('a teammate granted the questionnaire at no client sees nothing of any', async () => {
    for (const { id } of [mine, other, foreign]) {
      // oxlint-disable-next-line no-await-in-loop -- one record after another
      page = await openedBy(tiaToken, id);
      expect(page.host.innerHTML).toBe('');
      // oxlint-disable-next-line no-await-in-loop -- one record after another
      await page.unmount();
    }
  });

  it('a teammate granted it at one client sees that client’s answers and submitted date, and nothing of another client or business', async () => {
    await grantAtClient(tia, mine.id, 'questionnaire', 'read');
    page = await openedBy(tiaToken, mine.id);
    await until(
      'the answers are drawn',
      () => page?.find(`[data-question="${PHONE}"]`)?.textContent.includes(mine.canary) === true,
    );
    expect(page.find('[data-website-progress]')?.textContent).toMatch(/^\d+ of \d+ answered$/u);
    expect(page.find('[data-website-submissions]')?.textContent).toMatch(/^Submitted /u);
    expect(page.find('input, textarea, select, button, form, a')).toBeNull();
    for (const { canary } of [other, foreign]) expect(page.host.innerHTML).not.toContain(canary);
    await page.unmount();

    for (const { id } of [other, foreign]) {
      // oxlint-disable-next-line no-await-in-loop -- one record after another
      page = await openedBy(tiaToken, id);
      expect(page.host.innerHTML).toBe('');
      // oxlint-disable-next-line no-await-in-loop -- one record after another
      await page.unmount();
    }
  });
});
