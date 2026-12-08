// SPDX-License-Identifier: AGPL-3.0-only
//
// #2714 criterion 2: each show rule, with fixture answers drawn from the voice app's behaviour
// (voice-generator e7f9870, src/App.tsx QuestionField and src/questionnaire-controls.ts).

import { describe, expect, it } from 'vitest';
import {
  VOICE_V5,
  choicesFor,
  followupShows,
  loadVoiceDefinition,
  questionShows,
  withMain,
  withTick,
  type VoiceAnswer,
  type VoiceAnswers,
} from '../../packages/core-records/src/voice/index.ts';

const a = (main: string | string[], followup = '', note = ''): VoiceAnswer => ({
  main,
  followup,
  note,
});

// yn, follow-up "What, and why?"
const CREATIVE_AVOID = 'q_358ebad9bb6a';
// yn, no follow-up
const VOICE_0_10 = 'q_cb6c36bd0bab';
// voice-2-12: yn whose follow-up comes from the display override
const STEER_CLEAR = 'q_4cc6d26e58d2';
// pick, custom_detail options, searchable dropdown
const MESSAGE_SENDER = 'q_115e108b786e';
const NAMED_FOUNDER = 'opt_9654e61f7086';
const OUR_TEAM = 'opt_6ab35584162d';
// tick, custom_detail Other, exclusive Nobody
const CREATIVE_PEOPLE = 'q_7ae636034949';
// pick with "Something else"
const CALL_THEM = 'q_218b8b512372';
const SOMETHING_ELSE = 'opt_b5ab5b4b05e4';
const CLIENTS = 'opt_4936d42029db';
// objections-followup-permission-v3, yn
const PERMISSION = 'q_c73049d1f561';
// objections-followup-count-v3, visible_when permission is Yes
const COUNT = 'q_efa94d473048';
// voice-1-7, tick, exclusive None of these
const PRACTICAL = 'q_f9fc03ee668a';
// voice-practical-priority-v3, option_map on voice-1-7
const PRIORITY = 'q_2eb5c221f61d';

describe('#2714 follow-up show rules', () => {
  it('a follow-up shows on Yes, not on No, Not sure or no answer', () => {
    expect(followupShows(VOICE_V5, { [CREATIVE_AVOID]: a('Yes') }, CREATIVE_AVOID)).toBe(true);
    for (const main of ['No', 'Not sure', '']) {
      expect(followupShows(VOICE_V5, { [CREATIVE_AVOID]: a(main) }, CREATIVE_AVOID)).toBe(false);
    }
    expect(followupShows(VOICE_V5, {}, CREATIVE_AVOID)).toBe(false);
  });

  it('a question with no follow-up never shows one, Yes included', () => {
    expect(followupShows(VOICE_V5, { [VOICE_0_10]: a('Yes') }, VOICE_0_10)).toBe(false);
  });

  it("voice-2-12's follow-up, from the display override, shows on Yes", () => {
    expect(followupShows(VOICE_V5, { [STEER_CLEAR]: a('Yes') }, STEER_CLEAR)).toBe(true);
  });

  it('a follow-up shows on a custom_detail option, pick and tick, and not on the others', () => {
    expect(followupShows(VOICE_V5, { [MESSAGE_SENDER]: a(NAMED_FOUNDER) }, MESSAGE_SENDER)).toBe(
      true,
    );
    expect(followupShows(VOICE_V5, { [MESSAGE_SENDER]: a(OUR_TEAM) }, MESSAGE_SENDER)).toBe(false);
    const other = 'opt_6a764ee38bf4';
    const team = 'opt_208e4585b6c5';
    expect(followupShows(VOICE_V5, { [CREATIVE_PEOPLE]: a([team, other]) }, CREATIVE_PEOPLE)).toBe(
      true,
    );
    expect(followupShows(VOICE_V5, { [CREATIVE_PEOPLE]: a([team]) }, CREATIVE_PEOPLE)).toBe(false);
  });

  it('a follow-up shows on "Something else" in a pick, not on another option', () => {
    expect(followupShows(VOICE_V5, { [CALL_THEM]: a(SOMETHING_ELSE) }, CALL_THEM)).toBe(true);
    expect(followupShows(VOICE_V5, { [CALL_THEM]: a(CLIENTS) }, CALL_THEM)).toBe(false);
  });

  it('moving off a custom_detail option clears its follow-up, as the voice app does', () => {
    const before = a(NAMED_FOUNDER, 'Sam Lee');
    expect(withMain(VOICE_V5, MESSAGE_SENDER, before, OUR_TEAM)).toEqual(a(OUR_TEAM));
    const custom = 'opt_b745d961f2a3';
    expect(withMain(VOICE_V5, MESSAGE_SENDER, before, custom)).toEqual(a(custom, 'Sam Lee'));
  });
});

describe('#2714 visible_when (the v5 rule on q_efa94d473048)', () => {
  it('shows only while objections-followup-permission-v3 is Yes', () => {
    expect(questionShows(VOICE_V5, { [PERMISSION]: a('Yes') }, COUNT)).toBe(true);
    expect(questionShows(VOICE_V5, { [PERMISSION]: a('No') }, COUNT)).toBe(false);
    expect(questionShows(VOICE_V5, {}, COUNT)).toBe(false);
    expect(questionShows(VOICE_V5, {}, PERMISSION)).toBe(true);
  });

  it('a hidden question keeps its answer: hiding it changes nothing in the answers', () => {
    const answers: VoiceAnswers = { [PERMISSION]: a('Yes'), [COUNT]: a('Three times') };
    const after: VoiceAnswers = {
      ...answers,
      [PERMISSION]: withMain(VOICE_V5, PERMISSION, a('Yes'), 'No'),
    };
    expect(questionShows(VOICE_V5, after, COUNT)).toBe(false);
    expect(after[COUNT]).toEqual(a('Three times'));
  });

  it('any-of: a list in visible_when matches any one value, and a tick parent matches by option code', () => {
    const def = loadVoiceDefinition(
      bank([
        q('parent', 'tick', { options: [opt('o1'), opt('o2'), opt('o3')] }),
        q('child', 'line', { visible_when: { source_id: 'parent', main: ['o2', 'o3'] } }),
      ]),
    );
    expect(questionShows(def, { c_parent: a(['o1', 'o3']) }, 'c_child')).toBe(true);
    expect(questionShows(def, { c_parent: a(['o1']) }, 'c_child')).toBe(false);
  });
});

describe('#2714 visible_when chains and their depth', () => {
  it("a question shows only while its parent shows, so a hidden parent's stale answer opens nothing", () => {
    const def = loadVoiceDefinition(
      bank([
        q('top', 'yn'),
        q('mid', 'yn', { visible_when: { source_id: 'top', main: 'Yes' } }),
        q('low', 'line', { visible_when: { source_id: 'mid', main: 'Yes' } }),
      ]),
    );
    expect(questionShows(def, { c_top: a('Yes'), c_mid: a('Yes') }, 'c_low')).toBe(true);
    expect(questionShows(def, { c_top: a('No'), c_mid: a('Yes') }, 'c_low')).toBe(false);
  });

  it('nesting is capped at depth 8, as the voice app counts it: nine levels below the top shows, ten never does', () => {
    const chain = Array.from({ length: 11 }, (_, i) =>
      i === 0
        ? q('n0', 'yn')
        : q(`n${i}`, 'yn', { visible_when: { source_id: `n${i - 1}`, main: 'Yes' } }),
    );
    const def = loadVoiceDefinition(bank(chain));
    const allYes = Object.fromEntries(chain.map((_, i) => [`c_n${i}`, a('Yes')]));
    expect(questionShows(def, allYes, 'c_n9')).toBe(true);
    expect(questionShows(def, allYes, 'c_n10')).toBe(false);
  });

  it('a definition whose visible_when names no question is refused at load', () => {
    expect(() =>
      loadVoiceDefinition(
        bank([q('lone', 'line', { visible_when: { source_id: 'missing', main: 'Yes' } })]),
      ),
    ).toThrow(/c_lone.*missing/u);
  });
});

describe('#2714 option_map (q_2eb5c221f61d)', () => {
  it("offers only the priorities whose voice-1-7 reason is ticked, in the bank's order", () => {
    const fast = 'opt_32b04073f74c';
    const location = 'opt_f10827b9b638';
    const choices = choicesFor(VOICE_V5, { [PRACTICAL]: a([fast, location]) }, PRIORITY);
    expect(choices.map((c) => c.text)).toEqual(['Location', 'Fast replies']);
    expect(choicesFor(VOICE_V5, {}, PRIORITY)).toEqual([]);
    expect(choicesFor(VOICE_V5, { [PRACTICAL]: a(['opt_cd93d5acc17c']) }, PRIORITY)).toEqual([]);
  });

  it('a question with no dependency offers its own options', () => {
    expect(choicesFor(VOICE_V5, {}, CALL_THEM)).toHaveLength(7);
  });
});

describe('#2714 exclusive options (the four v5 questions)', () => {
  const cases = [
    {
      name: 'creative-people',
      code: CREATIVE_PEOPLE,
      exclusive: 'opt_950e9c7f1aa4',
      other: 'opt_208e4585b6c5',
    },
    {
      name: 'voice-1-7',
      code: PRACTICAL,
      exclusive: 'opt_cd93d5acc17c',
      other: 'opt_f10827b9b638',
    },
    {
      name: 'profile-other-jobs-v2',
      code: 'q_66fc70b8bd04',
      exclusive: 'opt_9e2062cf8c19',
      other: 'opt_fbbe0f5de352',
    },
    {
      name: 'claims-feedback-permissions-v3 (None)',
      code: 'q_e9032804adbb',
      exclusive: 'opt_f5eb4c59e8ee',
      other: 'opt_6d384f6a471f',
    },
    {
      name: 'claims-feedback-permissions-v3 (Not sure)',
      code: 'q_e9032804adbb',
      exclusive: 'opt_8f07f81a4487',
      other: 'opt_b92ae7c99927',
    },
  ];
  for (const { name, code, exclusive, other } of cases) {
    it(`${name}: ticking the exclusive option clears the others; ticking another clears it`, () => {
      const one = withTick(VOICE_V5, code, a([other]), exclusive, true);
      expect(one.main).toEqual([exclusive]);
      expect(withTick(VOICE_V5, code, one, other, true).main).toEqual([other]);
      expect(withTick(VOICE_V5, code, a([other]), exclusive, false).main).toEqual([other]);
    });
  }

  it('"None of these" on a tick without exclusive_options clears the others too (voice-2-4)', () => {
    const none = 'opt_29f4e9178b04';
    const premium = 'opt_576844f73c10';
    const ticked = withTick(VOICE_V5, 'q_1ae197140bda', a([premium]), none, true);
    expect(ticked.main).toEqual([none]);
    expect(withTick(VOICE_V5, 'q_1ae197140bda', ticked, premium, true).main).toEqual([premium]);
  });
});

// A tiny bank in the v5 file's shape, for rules v5 itself does not reach.
type Extra = Record<string, unknown>;
function q(id: string, type: string, extra: Extra = {}): Extra {
  return {
    code: `c_${id}`,
    source_id: id,
    section: 'S',
    group: 'G',
    prompt: id,
    type,
    options: [],
    note: '',
    followup: '',
    examples: [],
    optional_step: false,
    ...extra,
  };
}
function opt(code: string): Extra {
  return { code, text: code };
}
function bank(questions: Extra[]): { bank: unknown; display: unknown } {
  return {
    bank: { version: 'test-v1', source_commit: '', questions },
    display: { version: 'test-v1', overrides: {} },
  };
}
