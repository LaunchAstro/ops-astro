// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
//
// Who sees the answers copied from a client's old questionnaire (#4203), against the real API and
// a fresh database: two clients of one business and one of another, each copied with an old answer
// of its own as a canary. A teammate granted the questionnaire at one client sees that client's
// old answers alone; before the grant, and at any other client, the brand voice section is not
// drawn at all. Every name and answer is made up.

import { randomUUID } from 'node:crypto';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { BrandVoiceSection } from '../../apps/web/src/screens/clients/brand-voice-section.tsx';
import { serverUrl } from '../acceptance/world.ts';
import {
  harness,
  outcome,
  tia,
  tiaToken,
  useClientsWorld,
} from '../authority/c32-clients-world.ts';
import { bravoOwnerCopies, importSpace, space } from '../records/brand-voice-import-world.ts';
import { grantAtClient } from '../records/brand-voice-world.ts';
import { freshClient } from '../records/client-record-world.ts';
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

/** A client copied by its business's owner with one old answer and no other. */
async function copied(key: 'alpha' | 'bravo'): Promise<Side> {
  const { token } = key === 'alpha' ? harness.world.ada : harness.world.bea;
  const { id } = await freshClient(`Old Answers ${key}`, token, key);
  const canary = `CANARY-old-${key}-${randomUUID().slice(0, 8)}`;
  const unmapped = [{ code: 'old_story', question: 'How did it start?', answer: canary }];
  const sent = space(id, 'Made-up', { answers: {}, unmapped, submittedAt: null });
  const done = await importSpace(sent, { token, key, apply: true });
  expect(outcome(done)).toEqual({ status: 200, code: 'ok' });
  return { id, canary };
}

/** The section as Tia, a teammate of alpha, opens it, once each of its reads is answered. */
async function openedByTia(clientId: string): Promise<Mounted> {
  const client = voiceClient(tiaToken, wire());
  const read = client.read.bind(client);
  const answered: string[] = [];
  client.read = (async (...args: Parameters<typeof read>) => {
    const answer = await read(...args);
    answered.push(args[0]);
    return answer;
  }) as typeof client.read;
  const mounted = await mount(
    <BrandVoiceSection client={client} grantKey={`alpha:${clientId}`} clientId={clientId} />,
  );
  await until('the questionnaire read is answered', () => answered.includes('questionnaire.get'));
  // The answer reaches the page a turn after the call returns.
  await settle();
  return mounted;
}

describe.skipIf(serverUrl === undefined)("a client's old answers on the record", () => {
  let mine: Side;
  let other: Side;
  let foreign: Side;

  beforeAll(async () => {
    if (serverUrl === undefined) return;
    await bravoOwnerCopies();
    mine = await copied('alpha');
    other = await copied('alpha');
    foreign = await copied('bravo');
  }, 120_000);

  it('a teammate sees them at the client they are granted, and nothing before the grant or at any other client', async () => {
    const all = [mine, other, foreign];
    const seesNothingAt = async (side: Side): Promise<void> => {
      page = await openedByTia(side.id);
      expect(page.find('[data-brand-voice]')).toBeNull();
      for (const { canary } of all) expect(page.host.innerHTML).not.toContain(canary);
      await page.unmount();
    };
    // oxlint-disable-next-line no-await-in-loop -- one record after another
    for (const side of all) await seesNothingAt(side);

    await grantAtClient(tia, mine.id, 'questionnaire', 'read');
    page = await openedByTia(mine.id);
    await until('the old answer is drawn', () => page?.find('[data-old-question]') !== null);
    expect(page.find('[data-old-question] dd')?.textContent).toBe(mine.canary);
    for (const { canary } of [other, foreign]) expect(page.host.innerHTML).not.toContain(canary);
    await page.unmount();
    // oxlint-disable-next-line no-await-in-loop -- one record after another
    for (const side of [other, foreign]) await seesNothingAt(side);
  });
});
