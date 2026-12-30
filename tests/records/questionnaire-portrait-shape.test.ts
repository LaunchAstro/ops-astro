// SPDX-License-Identifier: AGPL-3.0-only
//
// What a brand portrait must be (#4210): a headline, four sections in order, three to five values
// and three to eight quotes, each the client's own words. A fault quotes nothing. No database.

import { describe, expect, it } from 'vitest';
import { portraitFault } from '../../packages/core-records/src/voice/index.ts';
import { MADE_UP_WORDS, madeUpPortrait } from './questionnaire-pack-made-up.ts';

const ANSWERS = {
  q_one: { main: `Well. ${MADE_UP_WORDS[0]} Always.`, followup: MADE_UP_WORDS[1], note: '' },
  q_two: { main: [MADE_UP_WORDS[2]], followup: '', note: '' },
};
const [first, second, third] = MADE_UP_WORDS;
const GOOD = madeUpPortrait('A headline');

describe('a brand portrait', () => {
  it('passes with every quote in the answers, whatever its marks, spaces and capitals', () => {
    expect(portraitFault(GOOD, ANSWERS)).toBeUndefined();
    const typed = madeUpPortrait('A headline', [first.toUpperCase(), `${second}  `, third]);
    expect(portraitFault(typed.replaceAll('\n', '\r\n'), ANSWERS)).toBeUndefined();
    const curly = { q: { main: 'It’s our name on the van – always.' } };
    const said = "It's our name on the van - always.";
    const straight = madeUpPortrait('A headline', [said, said, said]);
    expect(portraitFault(straight, curly)).toBeUndefined();
  });

  it.each([
    ['no text', 5, 'as Markdown text'],
    ['too long', `${GOOD}${'x'.repeat(20_000)}`, 'as Markdown text'],
    ['no headline', GOOD.replace('# A headline', 'A headline'), 'headline'],
    ['a section renamed', GOOD.replace('## How you sound', '## CANARY'), 'sections'],
    ['two values', GOOD.replace('\n- **Fair prices.** You measure.', ''), 'three to five'],
    ['two quotes', madeUpPortrait('A headline', [first, second]), 'three to eight'],
    ['made-up words', madeUpPortrait('H', [first, 'CANARY words never said', third]), 'Quote 2'],
    ['a quote too short to tell', madeUpPortrait('H', [first, second, 'We turn up']), 'Quote 3'],
  ])('is refused with %s, quoting nothing', (_what, portrait, says) => {
    const fault = portraitFault(portrait, ANSWERS);
    expect(fault).toContain(says);
    expect(fault).not.toContain('CANARY');
  });
});
