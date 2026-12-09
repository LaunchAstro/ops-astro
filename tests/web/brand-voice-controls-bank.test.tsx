// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
/* oxlint-disable max-lines-per-function -- each case walks the whole bank in order */
//
// Every question of the v5 bank draws with its own control: the card names the control it
// drew, and no read-only stand-in is left. Every box, button and tick in every card has a name
// a screen reader reads. The searchable dropdown narrows its choices as the person types and
// chooses one from the keyboard. No database: each card is drawn alone with made-up answers.

import { act } from 'react';
import { describe, expect, it } from 'vitest';
import { VOICE_V5, type VoiceQuestion } from '../../packages/core-records/src/voice/definition.ts';
import type { VoiceAnswer, VoiceAnswers } from '../../packages/core-records/src/voice/rules.ts';
import { QuestionCard } from '../../apps/web/src/screens/brand-voice/question-card.tsx';
import { mount, type Mounted } from '../surfaces/mount.tsx';
import {
  INDUSTRY,
  INDUSTRY_BUILDING,
  REASONS,
  REASON_LOCATION,
} from './brand-voice-controls-world.ts';

/** The control a question should draw: its presentation, its control, or its own kind. */
const expected = (question: VoiceQuestion): string =>
  question.presentation ??
  (question.control.kind === 'default' ? question.kind : question.control.kind);

/** Made-up answers that give every dependent question a choice to draw. */
const ANSWERS: VoiceAnswers = {
  [REASONS]: { main: [REASON_LOCATION], followup: '', note: '' },
};

const ignored = (): null => null;

async function drawn(
  question: VoiceQuestion,
  onChange: (answer: VoiceAnswer) => void = ignored,
): Promise<Mounted> {
  return await mount(
    <QuestionCard
      definition={VOICE_V5}
      question={question}
      answers={ANSWERS}
      disabled={false}
      failure={undefined}
      onChange={onChange}
      onRetry={ignored}
    />,
  );
}

/** The name a screen reader gives a control: its aria-label, its label, or its own words. */
function nameOf(node: Element): string {
  const aria = node.getAttribute('aria-label');
  if (aria !== null && aria.trim() !== '') return aria;
  const labels = (node as HTMLInputElement).labels;
  const labelled =
    labels === null || labels === undefined ? '' : [...labels].map((l) => l.textContent).join(' ');
  return (labelled.trim() === '' ? (node.textContent ?? '') : labelled).trim();
}

const question = (code: string): VoiceQuestion => {
  const found = VOICE_V5.questions.find((each) => each.code === code);
  if (found === undefined) throw new Error(`no question ${code}`);
  return found;
};

describe('every v5 question draws with its own control', () => {
  it('a walk of the whole bank finds each card drawing its own control and no stand-in left', async () => {
    const wrong: string[] = [];
    for (const each of VOICE_V5.questions) {
      // oxlint-disable-next-line no-await-in-loop -- one card at a time, each unmounted after
      const page = await drawn(each);
      const control = page.find(`[data-question="${each.code}"] [data-voice-control]`);
      const named = (control as HTMLElement | null)?.dataset['voiceControl'];
      if (named !== expected(each) || page.text().includes('More options soon')) {
        wrong.push(`${each.code} ${expected(each)} drew ${named ?? 'nothing'}`);
      }
      // oxlint-disable-next-line no-await-in-loop -- one card at a time
      await page.unmount();
    }
    expect(wrong).toEqual([]);
  });

  it('every box, button and tick in every card has a name a screen reader reads', async () => {
    const unnamed: string[] = [];
    for (const each of VOICE_V5.questions) {
      // oxlint-disable-next-line no-await-in-loop -- one card at a time, each unmounted after
      const page = await drawn(each);
      for (const node of page.all('input, textarea, button, [role="checkbox"]')) {
        if (nameOf(node) === '') unnamed.push(`${each.code} ${node.tagName.toLowerCase()}`);
      }
      // oxlint-disable-next-line no-await-in-loop -- one card at a time
      await page.unmount();
    }
    expect(unnamed).toEqual([]);
  });

  it('the searchable dropdown narrows its choices as the person types and chooses one from the keyboard', async () => {
    const changes: VoiceAnswer[] = [];
    const page = await drawn(question(INDUSTRY), (answer) => {
      changes.push(answer);
    });
    await page.type(`[data-question="${INDUSTRY}"] input[type="search"]`, 'constr');
    const button = page.find(`[data-question="${INDUSTRY}"] .sel__btn`) as HTMLButtonElement;
    await act(() => {
      button.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    });
    const words = page
      .all(`[data-question="${INDUSTRY}"] li[role="option"]`)
      .map((node) => node.textContent?.trim());
    expect(words).toEqual(['Building and construction', 'Other']);
    await act(() => {
      button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(changes.at(-1)?.main).toBe(INDUSTRY_BUILDING);
  });
});
