// SPDX-License-Identifier: AGPL-3.0-only
//
// #3885: `questionnaire.get` reads both forms' earlier values through one helper and names a wrong
// `form` in one place. This holds what each form's read answers and asks: only answered questions
// have a history, in the questionnaire's order, up to the revision the answers were read at, and a
// client's own login is named on its own changes alone. Written against the two separate copies
// and green on them. No database: the transaction answers from the rows below.

import { describe, expect, it } from 'vitest';
import {
  QUESTIONNAIRE_READS,
  readQuestionnaire,
} from '../../packages/core-commands/src/reads/questionnaire-read.ts';
import { readWebsiteQuestionnaire } from '../../packages/core-commands/src/reads/questionnaire-website-read.ts';
import type { TenantQuery } from '../../packages/core-records/src/index.ts';
import { VOICE_V5, WEBSITE_V1 } from '../../packages/core-records/src/voice/index.ts';

const CLIENT = '11111111-1111-4111-8111-111111111111';
const RECORD = '22222222-2222-4222-8222-222222222222';
const READER = '33333333-3333-4333-8333-333333333333';
const said = (main: string) => ({ main, followup: '', note: '' });
const AT = '2026-12-01T03:04:05.000Z';

type Asked = readonly unknown[];

/** A transaction holding one record at revision 7, and one kept change of `changed`. */
function world(data: Readonly<Record<string, unknown>> | undefined, changed: string) {
  const histories: Asked[] = [];
  const answer = (sql: string, values: Asked): readonly unknown[] => {
    if (sql.includes('from public.clients c')) return [{ archived: false }];
    if (sql.includes('from public.live_record_links l'))
      return data === undefined ? [] : [{ id: RECORD, data, revision: '7' }];
    if (!sql.includes('from public.record_field_changes f')) return [];
    histories.push(values);
    return [
      {
        field_key: changed,
        old_value: null,
        new_value: said('Made-up'),
        by: 'Made Up',
        by_kind: 'human',
        at: new Date(AT),
      },
    ];
  };
  const tx = {
    businessId: 'business',
    query: (sql: string, values: Asked = []) => Promise.resolve(answer(sql, values)),
  } as unknown as TenantQuery;
  return { tx, histories };
}

const FORMS = [
  {
    form: 'brand_voice',
    definition: VOICE_V5,
    read: async (tx: TenantQuery, history: boolean, named?: string) =>
      await readQuestionnaire(tx, true, CLIENT, false, history, named),
  },
  {
    form: 'website_onboarding',
    definition: WEBSITE_V1,
    read: async (tx: TenantQuery, history: boolean, named?: string) =>
      await readWebsiteQuestionnaire(tx, CLIENT, false, history, named),
  },
];

describe.each(FORMS)('$form read with history', ({ definition, read }) => {
  const [first = '', second = ''] = definition.questions.map(({ code }) => code);
  // Held out of the questionnaire's order, beside a field that is no question of it.
  const data = {
    [second]: said('Two'),
    [first]: said('One'),
    made_up_field: said('No question'),
    questionnaire_version: definition.version,
  };

  it('asks for the answered questions in order, at the revision read, naming whom it is told to', async () => {
    const { tx, histories } = world(data, second);
    expect(await read(tx, true, READER)).toMatchObject({
      ok: true,
      questionnaire: {
        recordId: RECORD,
        history: {
          [first]: [],
          [second]: [{ from: null, to: said('Made-up'), by: 'Made Up', byKind: 'human', at: AT }],
        },
      },
    });
    expect(histories).toStrictEqual([['business', RECORD, [first, second], 10, 7, READER]]);
    expect(await read(tx, true)).toMatchObject({ ok: true });
    expect(histories[1]?.at(-1)).toBeNull();
  });

  it('gives an empty history before any answer, and none at all when it is not asked for', async () => {
    const unanswered = world({ questionnaire_version: definition.version }, first);
    const before = world(undefined, first);
    expect(await read(unanswered.tx, true)).toHaveProperty('questionnaire.history', {});
    expect(await read(before.tx, true)).toHaveProperty('questionnaire.history', {});
    const unasked = world(data, first);
    expect(await read(unasked.tx, false)).not.toHaveProperty('questionnaire.history');
    expect([unanswered, before, unasked].flatMap((one) => one.histories)).toStrictEqual([]);
  });
});

describe('the form questionnaire.get is asked for', () => {
  const { parse } = QUESTIONNAIRE_READS['questionnaire.get'];

  it.each([
    [undefined, false],
    ['brand_voice', false],
    ['website_onboarding', true],
  ])('%s is read, website %s', (form, website) => {
    expect(parse({ clientId: CLIENT, form })).toMatchObject({ ok: true, operands: { website } });
  });

  it.each([null, '', 'brand-voice', 1, ['website_onboarding']])(
    '%j is refused by name, before the later fields',
    (form) => {
      expect(parse({ clientId: CLIENT, form, snapshots: 'yes' })).toMatchObject({
        ok: false,
        refusal: {
          code: 'FIELD_VALUE_INVALID',
          names: ['form'],
          fixes: [
            'Send form as brand_voice or website_onboarding, or leave it out for brand_voice.',
          ],
        },
      });
    },
  );
});
