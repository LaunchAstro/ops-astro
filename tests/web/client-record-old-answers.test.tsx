// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
//
// The answers copied from a client's old questionnaire that match no question today (#4203), on
// the client's record: every one under its old question, word for word and read only, also for a
// client with no other answer. A copied submission says it was copied, and when. A client with
// none sees no such part. The server's own view of made-up answers is what the section reads; who
// may read them is `client-record-old-answers-isolation-api.test.tsx`.

import { describe, expect, it } from 'vitest';
import type { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { BrandVoiceSection } from '../../apps/web/src/screens/clients/brand-voice-section.tsx';
import { questionnaireView } from '../../packages/core-commands/src/reads/questionnaire-read.ts';
import { VOICE_V5 } from '../../packages/core-records/src/voice/definition.ts';
import { mount, settle } from '../surfaces/mount.tsx';

const CLIENT_ID = '7a3c1f0e-0000-4000-8000-000000000001';
const LINE = 'q_9b3091711feb';
const DAY = new Intl.DateTimeFormat('en-AU', { dateStyle: 'medium' });
const OLD = [
  { code: 'old_story', question: 'How did it start?', answer: 'In a shed.\nThen a shop.' },
  { code: 'old_story', question: 'How did it start?', answer: 'Asked twice, answered twice' },
  { code: 'old_tone', question: 'Any words to avoid?', answer: '"Cheap" <b>& cheerful</b>' },
];
const submission = (copiedAt: string | null) => ({
  submissionId: 'c9e2f3a1-0000-4000-8000-0000000000bb',
  version: VOICE_V5.version,
  submittedBy: 'a1b2c3d4-0000-4000-8000-0000000000cc',
  submittedAt: '2026-10-30T03:04:05.000Z',
  copiedFrom: copiedAt === null ? null : 'voice_app',
  copiedAt,
});

/** The section for a client holding `answers` and the old answers `unmapped`. */
async function drawn(
  answers: Readonly<Record<string, unknown>>,
  unmapped: typeof OLD,
  submissions: readonly ReturnType<typeof submission>[] = [],
) {
  const held = {
    clientId: CLIENT_ID,
    archived: false,
    version: VOICE_V5.version,
    recordId: 'b5d1c2a0-0000-4000-8000-0000000000aa',
    revision: 1,
    answers: answers as never,
    earlier: [],
    unmapped,
  };
  const value = questionnaireView(held, submissions);
  const client = {
    read: (name: string) =>
      Promise.resolve(
        name === 'questionnaire.get'
          ? { ok: true, value }
          : { unavailable: true, because: 'This fixture only serves the questionnaire.' },
      ),
  } as unknown as OperationsClient;
  const page = await mount(
    <BrandVoiceSection client={client} clientId={CLIENT_ID} grantKey="alpha:ada" />,
  );
  await settle();
  await settle();
  return page;
}

describe("a client's answers from the old questionnaire on the client record", () => {
  it('draws every old answer under its old question, word for word, for a client with no other', async () => {
    const page = await drawn({}, OLD);
    const part = page.find('[data-old-answers]');
    expect(part?.querySelector('summary')?.textContent).toBe(
      'Answers from the old questionnaire (3)',
    );
    const rows = [...(part?.querySelectorAll('[data-old-question]') ?? [])];
    expect(
      rows.map((row) => [
        row.querySelector('dt')?.textContent,
        row.querySelector('dd')?.textContent,
      ]),
    ).toEqual(OLD.map(({ question, answer }) => [question, answer]));
    expect(page.find('[data-brand-voice-empty]')).toBeNull();
    expect(part?.querySelector('b, input, textarea, select, button, form, a')).toBeNull();
  });

  it('draws no such part, and no heading for one, for a client with none', async () => {
    const some = await drawn({ [LINE]: { main: 'Made-up', followup: '', note: '' } }, []);
    expect(some.find('[data-question]')).not.toBeNull();
    const none = await drawn({}, []);
    expect(none.find('[data-brand-voice-empty]')).not.toBeNull();
    for (const page of [some, none]) expect(page.text()).not.toContain('old questionnaire');
  });

  it('a copied submission says when it was copied, and one made here does not', async () => {
    const copiedAt = '2026-12-30T01:00:00.000Z';
    const submitted = `Submitted ${DAY.format(new Date(submission(null).submittedAt))}`;
    const line = async (at: string | null) =>
      (await drawn({}, [], [submission(at)])).find('[data-brand-voice-submissions]')?.textContent;
    expect(await line(copiedAt)).toBe(
      `${submitted}, copied from the old questionnaire on ${DAY.format(new Date(copiedAt))}`,
    );
    expect(await line(null)).toBe(submitted);
  });
});
