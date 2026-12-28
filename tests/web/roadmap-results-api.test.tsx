// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
// @database-suite invariant: A client's Scaling Roadmap results: shown only with all 24 answered and equal to the voice app's score, else the count still needed; the teammate preview draws it read only; the client record shows the same score.
/* oxlint-disable max-lines-per-function -- one suite, its cases in order */
//
// A client's Scaling Roadmap results page, against the real API and a fresh database. The score
// shows only once all 24 roadmap questions of section five are answered, and is the voice app's
// own score for the same answers (a case from `tests/records/roadmap-score-cases.json`); until
// then the page says how many are still needed. A teammate sees the same page as a preview, with
// nothing to press and no write sent. The client record shows the same score. Every name and
// answer is made up.

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { BrandVoiceSection } from '../../apps/web/src/screens/clients/brand-voice-section.tsx';
import { RoadmapResultsScreen } from '../../apps/web/src/screens/brand-voice/RoadmapResults.tsx';
import type { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { saveVoiceAnswer } from '../../packages/core-records/src/voice/answers-store.ts';
import { VOICE_V5, type VoiceAnswer } from '../../packages/core-records/src/voice/index.ts';
import { roadmapQuestions } from '../../packages/core-records/src/voice/roadmap-score.ts';
import { serverUrl } from '../acceptance/world.ts';
import { harness, tia, tiaToken, useClientsWorld } from '../authority/c32-clients-world.ts';
import { clientPerson, grantAtClient } from '../records/brand-voice-world.ts';
import { freshClient } from '../records/client-record-world.ts';
import { mount, type Mounted } from '../surfaces/mount.tsx';
import { until, voiceClient, wire } from './brand-voice-screen-world.tsx';

useClientsWorld();

let page: Mounted | null = null;
afterEach(async () => {
  await page?.unmount();
  page = null;
});

interface Case {
  readonly name: string;
  readonly answers: Readonly<Record<string, VoiceAnswer>>;
  readonly expected: {
    readonly overall: number;
    readonly tier: string;
    readonly weakest: string;
    readonly stages: Readonly<Record<string, { readonly yes: number }>>;
  };
}
const cases = (
  JSON.parse(
    readFileSync(join(import.meta.dirname, '../records/roadmap-score-cases.json'), 'utf8'),
  ) as { readonly cases: readonly Case[] }
).cases;
const TEN_YES = cases.find((each) => each.name.startsWith('ten Yes')) as Case;

const WRITES = new Set(['questionnaire.answer', 'questionnaire.submit']);

/** The answers saved for a client through the answer store, as the client person. */
async function answer(
  clientId: string,
  actorId: string,
  answers: Readonly<Record<string, VoiceAnswer>>,
): Promise<void> {
  await harness.world.db.app.withBusiness(harness.world.alpha, async (tx) => {
    for (const [questionCode, value] of Object.entries(answers)) {
      // oxlint-disable-next-line no-await-in-loop -- one answer after another, in one transaction
      const saved = await saveVoiceAnswer(tx, {
        clientId,
        version: VOICE_V5.version,
        questionCode,
        value,
        actorId,
        operationId: randomUUID(),
      });
      if (!saved.ok) throw new Error(`answer ${questionCode}: ${saved.refusal.code}`);
    }
  });
}

async function openResults(clientId: string, client: OperationsClient): Promise<Mounted> {
  const mounted = await mount(
    <RoadmapResultsScreen client={client} grantKey={`alpha:${clientId}`} clientId={clientId} />,
  );
  await until(
    'the results page knows who is reading',
    () => mounted.host.querySelector<HTMLElement>('[data-roadmap-mode]') !== null,
  );
  return mounted;
}

describe.skipIf(serverUrl === undefined)('the Scaling Roadmap results page', () => {
  it('with 23 of the 24 answered, it shows no score and says one more question is needed', async () => {
    const client = await freshClient('Roadmap Nearly');
    const person = await clientPerson(client.id);
    const last = roadmapQuestions(VOICE_V5).at(-1)?.code;
    await answer(
      client.id,
      person.actorId,
      Object.fromEntries(Object.entries(TEN_YES.answers).filter(([code]) => code !== last)),
    );
    page = await openResults(client.id, voiceClient(person.token, wire()));

    expect(
      page.host.querySelector<HTMLElement>('[data-roadmap-mode]')?.dataset['roadmapMode'],
    ).toBe('client');
    expect(
      page.host.querySelector<HTMLElement>('[data-roadmap-needed]')?.dataset['roadmapNeeded'],
    ).toBe('1');
    expect(page.text()).toContain('Answer 1 more question to see your results.');
    expect(page.text()).toContain('23 of 24 answered');
    expect(page.host.querySelector<HTMLElement>('[data-roadmap-score]')).toBeNull();
  });

  it("with all 24 answered, it shows the voice app's score, tier, weakest stage and stages", async () => {
    const client = await freshClient('Roadmap Done');
    const person = await clientPerson(client.id);
    await answer(client.id, person.actorId, TEN_YES.answers);
    page = await openResults(client.id, voiceClient(person.token, wire()));
    await until(
      'the score is drawn',
      () => page?.host.querySelector<HTMLElement>('[data-roadmap-score]') !== null,
    );

    const score = page.host.querySelector<HTMLElement>('[data-roadmap-score]');
    expect(score?.dataset['roadmapScore']).toBe(String(TEN_YES.expected.overall));
    expect(score?.dataset['roadmapTier']).toBe(TEN_YES.expected.tier);
    expect(
      page.host.querySelector<HTMLElement>('[data-roadmap-weakest]')?.dataset['roadmapWeakest'],
    ).toBe(TEN_YES.expected.weakest);
    for (const [stage, part] of Object.entries(TEN_YES.expected.stages)) {
      expect(page.host.querySelector(`[data-roadmap-stage="${stage}"]`)?.textContent).toContain(
        `${String(part.yes)} of 3`,
      );
    }
    expect(page.host.querySelectorAll('[data-roadmap-category]')).toHaveLength(4);
    expect(page.host.querySelector<HTMLElement>('[data-roadmap-needed]')).toBeNull();
    expect(page.text()).not.toContain('Preview.');
  });

  it("a teammate's preview draws the same page, labelled, with nothing to press and no write", async () => {
    const client = await freshClient('Roadmap Preview');
    const person = await clientPerson(client.id);
    await answer(client.id, person.actorId, TEN_YES.answers);
    await grantAtClient(tia, client.id, 'questionnaire', 'read');
    const on = wire();
    page = await openResults(client.id, voiceClient(tiaToken, on));
    await until(
      'the score is drawn',
      () => page?.host.querySelector<HTMLElement>('[data-roadmap-score]') !== null,
    );

    expect(
      page.host.querySelector<HTMLElement>('[data-roadmap-mode]')?.dataset['roadmapMode'],
    ).toBe('preview');
    expect(page.text()).toContain('The client sees these results.');
    expect(
      page.host.querySelector<HTMLElement>('[data-roadmap-score]')?.dataset['roadmapScore'],
    ).toBe(String(TEN_YES.expected.overall));
    expect(page.all('input, textarea, select, button')).toEqual([]);
    expect(on.sent.filter((call) => WRITES.has(call.name))).toEqual([]);
  });

  it("the client record's Brand voice section shows the same score, and the count before it", async () => {
    const client = await freshClient('Roadmap Record');
    const person = await clientPerson(client.id);
    await grantAtClient(tia, client.id, 'questionnaire', 'read');
    const first = Object.entries(TEN_YES.answers).slice(0, 20);
    await answer(client.id, person.actorId, Object.fromEntries(first));
    const section = async (): Promise<Mounted> => {
      const mounted = await mount(
        <BrandVoiceSection
          client={voiceClient(tiaToken, wire())}
          grantKey={`alpha:${client.id}`}
          clientId={client.id}
        />,
      );
      await until(
        'the roadmap line is drawn',
        () => mounted.host.querySelector<HTMLElement>('[data-roadmap-door]') !== null,
      );
      return mounted;
    };

    page = await section();
    expect(
      page.host.querySelector<HTMLElement>('[data-roadmap-door]')?.dataset['roadmapDoor'],
    ).toBe('not-yet');
    expect(page.text()).toContain('20 of 24 answered: 4 more to see the results');
    await page.unmount();

    await answer(client.id, person.actorId, TEN_YES.answers);
    page = await section();
    expect(
      page.host.querySelector<HTMLElement>('[data-roadmap-door]')?.dataset['roadmapDoor'],
    ).toBe(String(TEN_YES.expected.overall));
    expect(
      page.host.querySelector<HTMLElement>('[data-roadmap-door] a')?.getAttribute('href'),
    ).toBe(`/portal/${client.id}/brand-voice/roadmap/`);
  });
});
