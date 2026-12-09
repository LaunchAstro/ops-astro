// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
/* oxlint-disable max-lines-per-function -- each case walks one edit sequence in order */
//
// What the richer controls write, edit by edit. Rows added, typed, emptied and removed; lines
// typed and cleared; website words moved off Yes and back; a priority whose reason is unticked:
// after every edit the answer handed up is one the server's own check accepts, and the voice
// app's readers (copied below from its src/questionnaire-controls.ts at e7f9870) read back what
// was typed. In the teammate preview every box and button of a richer control is held, the
// search box and Add another are not drawn, and pressing everything hands up nothing. No
// database: the cards are drawn alone, holding their answers as the screen does.

import { act, useState, type ReactElement } from 'react';
import { describe, expect, it } from 'vitest';
import { checkVoiceAnswer } from '../../packages/core-records/src/voice/check.ts';
import { VOICE_V5 } from '../../packages/core-records/src/voice/definition.ts';
import {
  answerOf,
  voiceQuestion,
  type VoiceAnswer,
  type VoiceAnswers,
} from '../../packages/core-records/src/voice/rules.ts';
import { QuestionCard } from '../../apps/web/src/screens/brand-voice/question-card.tsx';
import { mount, type Mounted } from '../surfaces/mount.tsx';
import {
  ADMIRED,
  INDUSTRY,
  OFFERS,
  PARAGRAPH,
  PRICES,
  PRIORITY,
  PRIORITY_LOCATION,
  PRIORITY_REPLIES,
  REASONS,
  REASON_LOCATION,
  REASON_REPLIES,
  WEBSITE,
  field,
  tick,
} from './brand-voice-controls-world.ts';

/** The voice app's own readers at e7f9870, so what is written here reads the same there. */
const voiceApp = {
  decodeFields(fields: readonly string[], row: string): { values: string[]; legacy: string } {
    if (!row) return { values: fields.map(() => ''), legacy: '' };
    const lines = row.split('\n');
    if (
      lines.length !== fields.length ||
      !fields.every((label, index) => lines[index]?.startsWith(`${label}: `))
    )
      return { values: fields.map(() => ''), legacy: row };
    const encoded = fields.map((label, index) => (lines[index] ?? '').slice(label.length + 2));
    if (encoded.some((value) => /\\(?:[^\\n]|$)/u.test(value.replaceAll(/\\(?:\\|n)/gu, ''))))
      return { values: fields.map(() => ''), legacy: row };
    return {
      values: encoded.map((value) =>
        value.replaceAll(/\\(\\|n)/gu, (_, character: string) => (character === 'n' ? '\n' : '\\')),
      ),
      legacy: '',
    };
  },
  organisationLines(main: string | readonly string[]): string[] {
    const lines = typeof main === 'string' ? main.split('\n') : main.flatMap((v) => v.split('\n'));
    return lines.at(-1) === '' ? lines : [...lines, ''];
  },
  websiteWords(followup: string): { url: string; words: string } {
    const match = /^Page URL: ([^\n]*)\nWords to change:\n([\s\S]*)$/u.exec(followup);
    return { url: match?.[1] ?? '', words: match?.[2] ?? followup };
  },
};

interface Held {
  readonly sent: { readonly code: string; readonly answer: VoiceAnswer }[];
  answers: VoiceAnswers;
}

/** The cards for `codes`, holding their answers as the screen does; every change is noted. */
async function cards(
  codes: readonly string[],
  start: VoiceAnswers,
  disabled = false,
): Promise<{ readonly page: Mounted; readonly held: Held }> {
  const held: Held = { sent: [], answers: start };
  function Cards(): ReactElement {
    const [answers, setAnswers] = useState<VoiceAnswers>(start);
    return (
      <>
        {codes.map((code) => (
          <QuestionCard
            key={code}
            definition={VOICE_V5}
            question={voiceQuestion(VOICE_V5, code) ?? VOICE_V5.questions[0]!}
            answers={answers}
            disabled={disabled}
            failure={undefined}
            onChange={(answer) => {
              held.sent.push({ code, answer });
              held.answers = { ...held.answers, [code]: answer };
              setAnswers(held.answers);
            }}
            onRetry={() => null}
          />
        ))}
      </>
    );
  }
  return { page: await mount(<Cards />), held };
}

/** Every answer handed up so far is one the server's check accepts, against the answers then. */
function everyAccepted(held: Held): void {
  const answers: Record<string, VoiceAnswer> = {};
  for (const { code, answer } of held.sent) {
    const checked = checkVoiceAnswer(VOICE_V5, answers, code, answer);
    expect(checked.ok, `${code} ${JSON.stringify(answer)}`).toBe(true);
    answers[code] = answer;
  }
}

async function pressIn(page: Mounted, scope: string, words: string): Promise<void> {
  const button = page
    .all(`${scope} button`)
    .find((node) => node.textContent?.trim().startsWith(words));
  expect(button, `${scope}: ${words}`).toBeInstanceOf(HTMLButtonElement);
  await act(() => {
    (button as HTMLButtonElement).click();
  });
}

const card = (code: string): string => `[data-question="${code}"]`;
const row = (code: string, at: number): string => `${card(code)} [data-voice-row="${String(at)}"]`;
const main = (held: Held, code: string): unknown => answerOf(held.answers, code)?.main;

describe('what the richer controls write, edit by edit', () => {
  it('repeatable text: rows added, typed, emptied and removed always save an answer the server accepts', async () => {
    const { page, held } = await cards([OFFERS], {});
    await page.type(field(OFFERS, 'Entry 1'), 'Family portraits');
    await pressIn(page, card(OFFERS), 'Add another');
    await pressIn(page, card(OFFERS), 'Add another');
    await page.type(field(OFFERS, 'Entry 3'), 'Shopfront photos');
    expect(main(held, OFFERS)).toEqual(['Family portraits', '', 'Shopfront photos']);
    await page.type(field(OFFERS, 'Entry 3'), '');
    expect(main(held, OFFERS)).toEqual(['Family portraits']);
    expect(page.host.querySelector(field(OFFERS, 'Entry 3'))).not.toBeNull();
    await pressIn(page, row(OFFERS, 0), 'Remove');
    expect(main(held, OFFERS)).toEqual([]);
    expect(page.host.querySelector(field(OFFERS, 'Entry 1'))).not.toBeNull();
    everyAccepted(held);
  });

  it('repeatable fields: rows with backslashes and line breaks, emptied and removed, save rows the server accepts and the voice app reads back', async () => {
    const fields = ['Offer', 'Price or range'];
    const start = {
      [PRICES]: { main: ['Offer: Two\\nlines\nPrice or range: $1'], followup: '', note: '' },
    };
    const { page, held } = await cards([PRICES], start);
    expect(
      (page.host.querySelector(field(PRICES, 'Offer 1')) as HTMLTextAreaElement | null)?.value,
    ).toBe('Two\nlines');
    await page.type(field(PRICES, 'Price or range 1'), 'C:\\ $2');
    await pressIn(page, card(PRICES), 'Add another');
    await page.type(field(PRICES, 'Offer 2'), 'Headshots');
    const rows = main(held, PRICES) as string[];
    expect(rows.map((each) => voiceApp.decodeFields(fields, each))).toEqual([
      { values: ['Two\nlines', 'C:\\ $2'], legacy: '' },
      { values: ['Headshots', ''], legacy: '' },
    ]);
    await page.type(field(PRICES, 'Offer 2'), '');
    expect(main(held, PRICES)).toHaveLength(1);
    await pressIn(page, row(PRICES, 0), 'Remove');
    expect(main(held, PRICES)).toEqual([]);
    everyAccepted(held);
  });

  it('repeatable lines: lines typed, cleared in the middle and removed save one text the voice app reads as the same lines', async () => {
    const label = 'Organisation name or website URL';
    const { page, held } = await cards([ADMIRED], {});
    await page.type(field(ADMIRED, `${label} 1`), 'Harbour Lane Bakery');
    await page.type(field(ADMIRED, `${label} 2`), 'example.test');
    await page.type(field(ADMIRED, `${label} 3`), 'Third, with a comma');
    expect(voiceApp.organisationLines(main(held, ADMIRED) as string)).toEqual([
      'Harbour Lane Bakery',
      'example.test',
      'Third, with a comma',
      '',
    ]);
    await page.type(field(ADMIRED, `${label} 2`), '');
    expect(main(held, ADMIRED)).toBe('Harbour Lane Bakery\n\nThird, with a comma');
    await pressIn(page, row(ADMIRED, 1), 'Remove');
    expect(main(held, ADMIRED)).toBe('Harbour Lane Bakery\nThird, with a comma');
    everyAccepted(held);
  });

  it('website words: Yes, the page and words, then No, Not sure and Yes again keep the detail and save what the server accepts', async () => {
    const { page, held } = await cards([WEBSITE], {});
    const choose = async (words: string): Promise<void> => {
      await pressIn(page, `${card(WEBSITE)} [role="group"]`, words);
    };
    await choose('Yes');
    await page.type(field(WEBSITE, 'Page URL'), 'https://example.test/about');
    await page.type(field(WEBSITE, 'Words to change'), 'world-class\nsynergy');
    await choose('No');
    await choose('Not sure');
    await choose('Yes');
    const answer = answerOf(held.answers, WEBSITE);
    expect(answer?.main).toBe('Yes');
    expect(voiceApp.websiteWords(answer?.followup ?? '')).toEqual({
      url: 'https://example.test/about',
      words: 'world-class\nsynergy',
    });
    everyAccepted(held);
  });

  it('website words: an earlier free-text answer is kept in the words on the first choice, never lost', async () => {
    const start = { [WEBSITE]: { main: 'Leading provider', followup: '', note: '' } };
    const { page, held } = await cards([WEBSITE], start);
    expect(
      page.host.querySelector(`${card(WEBSITE)} [data-voice-retained]`)?.textContent,
    ).toContain('Leading provider');
    await pressIn(page, `${card(WEBSITE)} [role="group"]`, 'No');
    const answer = answerOf(held.answers, WEBSITE);
    expect(answer?.main).toBe('No');
    expect(voiceApp.websiteWords(answer?.followup ?? '').words).toContain('Leading provider');
    everyAccepted(held);
  });

  it('the priority, chosen from two ticks, keeps its answer when its tick goes, and moving it to a reason still ticked saves', async () => {
    const { page, held } = await cards([REASONS, PRIORITY], {});
    await tick(page, REASONS, REASON_LOCATION);
    await tick(page, REASONS, REASON_REPLIES);
    await page.click(`${card(PRIORITY)} .sel__btn`);
    const options = page.all(`${card(PRIORITY)} li[role="option"]`);
    await act(() => {
      (options[1] as HTMLElement).click();
    });
    expect(main(held, PRIORITY)).toBe(PRIORITY_REPLIES);
    await tick(page, REASONS, REASON_REPLIES);
    expect(main(held, PRIORITY)).toBe(PRIORITY_REPLIES);
    expect(held.sent.filter((each) => each.code === PRIORITY)).toHaveLength(1);
    expect(page.host.querySelector(`${card(PRIORITY)} [data-voice-retained]`)).not.toBeNull();

    await page.click(`${card(PRIORITY)} .sel__btn`);
    const left = page.all(`${card(PRIORITY)} li[role="option"]`);
    expect(left.map((node) => node.textContent?.trim())).toEqual(['Location']);
    await act(() => {
      (left[0] as HTMLElement).click();
    });
    expect(main(held, PRIORITY)).toBe(PRIORITY_LOCATION);
    expect(held.sent.filter((each) => each.code === PRIORITY)).toHaveLength(2);
    expect(page.host.querySelector(`${card(PRIORITY)} [data-voice-retained]`)).toBeNull();
    everyAccepted(held);
  });

  it('the teammate preview holds every box and button of every richer control, and pressing them hands up nothing', async () => {
    const rich = [OFFERS, PRICES, ADMIRED, WEBSITE, PRIORITY, PARAGRAPH, INDUSTRY, REASONS];
    const start: VoiceAnswers = {
      [OFFERS]: { main: ['One', 'Two'], followup: '', note: '' },
      [PRICES]: { main: ['Offer: A\nPrice or range: $1'], followup: '', note: '' },
      [ADMIRED]: { main: 'Harbour Lane Bakery', followup: '', note: '' },
      [WEBSITE]: {
        main: 'Yes',
        followup: 'Page URL: https://example.test\nWords to change:\nx',
        note: '',
      },
      [REASONS]: { main: [REASON_LOCATION], followup: '', note: '' },
    };
    const { page, held } = await cards(rich, start, true);
    expect(page.all('input[type="search"]')).toEqual([]);
    expect(page.text()).not.toContain('Add another');
    for (const node of page.all('[data-voice-control] :is(input, textarea, button)')) {
      expect((node as HTMLInputElement).disabled, node.outerHTML.slice(0, 80)).toBe(true);
      // oxlint-disable-next-line no-await-in-loop -- one control after another
      await act(() => {
        (node as HTMLElement).click();
      });
    }
    expect(held.sent).toEqual([]);
  });
});
