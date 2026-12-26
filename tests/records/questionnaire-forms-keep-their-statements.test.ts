// SPDX-License-Identifier: AGPL-3.0-only
//
// #3885: the brand voice and website onboarding forms keep their records through one set of
// helpers. This holds what each form asks of the database for a first answer, a later answer and
// a read: every statement, in order, with its values in place, so the client's lock stays first
// and neither form ever names the other's type, link or release. Written against the two separate
// copies and green on them. No database: the transaction answers from the rows below.

import { describe, expect, it } from 'vitest';
import {
  readVoiceAnswers,
  saveVoiceAnswer,
} from '../../packages/core-records/src/voice/answers-store.ts';
import { VOICE_V5, WEBSITE_V1 } from '../../packages/core-records/src/voice/index.ts';
import type { TenantQuery } from '../../packages/core-records/src/index.ts';
import {
  readWebsiteAnswers,
  saveWebsiteAnswer,
} from '../../packages/core-records/src/voice/website-store.ts';

const BUSINESS = 'business';
const CLIENT = 'client';
const RECORD = 'record';
const VALUE = { main: 'Made-up answer', followup: '', note: '' };

const squeezed = (sql: string): string => sql.replaceAll(/\s+/gu, ' ').trim();

/** The statement with each `$n` replaced by its value, so numbering is not part of the pin. */
const inPlace = (sql: string, values: readonly unknown[]): string =>
  squeezed(sql).replaceAll(/\$(\d+)/gu, (_, n: string) => {
    const value = values[Number(n) - 1];
    return typeof value === 'string' ? `'${value}'` : JSON.stringify(value);
  });

interface HeldRow {
  readonly id: string;
  readonly data: Readonly<Record<string, unknown>>;
  readonly revision: string;
}

/** A transaction that keeps each statement and answers the client, its records and the writes. */
function recording(rows: readonly HeldRow[], code = '') {
  const asked: string[] = [];
  const answer = (sql: string): readonly unknown[] => {
    if (sql.includes('from public.clients c')) return [{ archived: false }];
    if (sql.includes('from public.live_record_links l')) return rows;
    if (sql.startsWith('insert into public.records')) return [{ id: RECORD, revision: '1' }];
    if (sql.startsWith('insert')) return [];
    return [{ revision: '2', changed: [code] }];
  };
  const tx = {
    businessId: BUSINESS,
    query: (sql: string, values: readonly unknown[] = []) => {
      asked.push(inPlace(sql, values));
      return Promise.resolve(answer(squeezed(sql)));
    },
  } as unknown as TenantQuery;
  return { tx, asked };
}

const FORMS = [
  {
    form: 'brand voice',
    key: 'brand_voice',
    other: 'website_onboarding',
    name: 'Brand voice',
    definition: VOICE_V5,
    save: saveVoiceAnswer,
    read: readVoiceAnswers,
  },
  {
    form: 'website onboarding',
    key: 'website_onboarding',
    other: 'brand_voice',
    name: 'Website onboarding',
    definition: WEBSITE_V1,
    save: saveWebsiteAnswer,
    read: readWebsiteAnswers,
  },
] as const;

const clientRead = (lock: boolean): string =>
  squeezed(`select c.archived_at is not null as archived
    from public.clients c
    join public.records r on r.business_id = c.business_id and r.id = c.id and r.deleted_at is null
    join public.record_types t on t.business_id = r.business_id and t.id = r.record_type_id
     and t.key = 'client'
    where c.business_id = '${BUSINESS}' and c.id = '${CLIENT}'::uuid ${lock ? 'for update of c' : ''}`);

const recordsRead = (key: string): string =>
  squeezed(`select r.id::text as id, r.data, r.revision::text as revision
    from public.live_record_links l
    join public.records r on r.business_id = l.business_id and r.id = l.to_record_id
     and r.deleted_at is null
    join public.record_types t on t.business_id = r.business_id and t.id = r.record_type_id
     and t.key = '${key}'
    where l.business_id = '${BUSINESS}' and l.link_type = '${key}'
     and l.from_record_id = '${CLIENT}'::uuid
    order by l.created_at, l.id`);

/** The type, its fields, the record and its link, as a first answer writes them. */
function making({ key, name, definition }: (typeof FORMS)[number]): readonly string[] {
  const keys = ['questionnaire_version', ...definition.questions.map(({ code }) => code)];
  const labels = ['Questionnaire version', ...definition.questions.map(({ prompt }) => prompt)];
  return [
    `insert into public.record_types (business_id, id, key, name, origin, retention_class)
     values ('${BUSINESS}', gen_random_uuid(), '${key}', '${name}', 'preset', 'work')
     on conflict (business_id, key) do nothing`,
    `insert into public.field_defs (business_id, id, record_type_id, key, label, value_type, slot,
       write_mode, owning_operation, escalating_operation, visibility_class, searchable,
       unique_value, origin)
     select t.business_id, gen_random_uuid(), t.id, f.key, f.label,
       case when f.key = 'questionnaire_version' then 'text' else 'json' end, null, 'operation',
       array['questionnaire.answer']::text[], null, 'internal', false, false, 'preset'
     from public.record_types t
     cross join unnest(${JSON.stringify(keys)}::text[], ${JSON.stringify(labels)}::text[]) as f (key, label)
     where t.business_id = '${BUSINESS}' and t.key = '${key}'
     order by f.key
     on conflict (business_id, record_type_id, key) do nothing`,
    `insert into public.records (business_id, id, record_type_id, data)
     select '${BUSINESS}', gen_random_uuid(), t.id,
       jsonb_build_object('questionnaire_version'::text, '${definition.version}'::text)
     from public.record_types t where t.business_id = '${BUSINESS}' and t.key = '${key}'
     returning id::text as id, revision::text as revision`,
    `insert into public.live_record_links (business_id, id, link_type, from_record_id, to_record_id)
     values ('${BUSINESS}', gen_random_uuid(), '${key}', '${CLIENT}'::uuid, '${RECORD}'::uuid)`,
  ].map((sql) => squeezed(sql));
}

const kept = (code: string, before: unknown): string =>
  squeezed(`insert into public.record_field_changes
    (business_id, record_id, field_key, old_value, new_value, revision, actor_id, operation_id)
    values ('${BUSINESS}', '${RECORD}'::uuid, '${code}',
      ${before === null ? 'null' : `'${JSON.stringify(before)}'`}::text::jsonb,
      '${JSON.stringify(VALUE)}'::text::jsonb, 2, 'actor', 'operation')`);

/** One made-up answer to the form's first text question. */
function answerTo({ form, definition }: (typeof FORMS)[number]) {
  const code = definition.questions.find(({ kind }) => kind === 'short' || kind === 'line')?.code;
  if (code === undefined) throw new Error(`${form} has no text question`);
  return {
    clientId: CLIENT,
    version: definition.version,
    questionCode: code,
    value: VALUE,
    actorId: 'actor',
    operationId: 'operation',
  };
}

const row = (version: string, data: object = {}, id = RECORD): HeldRow => ({
  id,
  data: { questionnaire_version: version, ...data },
  revision: '1',
});

describe.each(FORMS)('the $form records', (one) => {
  const { key, other, definition, save, read } = one;
  const answer = answerTo(one);
  const code = answer.questionCode;

  it('a first answer locks the client, reads its records, then makes the record and its link', async () => {
    const { tx, asked } = recording([], code);
    expect(await save(tx, answer)).toMatchObject({ ok: true, recordId: RECORD, revision: 2 });
    expect(asked.slice(0, 6)).toStrictEqual([clientRead(true), recordsRead(key), ...making(one)]);
    expect(asked.slice(7)).toStrictEqual([kept(code, null)]);
    expect(asked.join('\n')).not.toContain(`'${other}'`);
  });

  it('a later answer makes nothing and keeps the value it replaced', async () => {
    const before = { ...VALUE, main: 'Made-up earlier answer' };
    const { tx, asked } = recording([row(definition.version, { [code]: before })], code);
    expect(await save(tx, answer)).toMatchObject({ ok: true, changed: true });
    expect(asked.slice(0, 2)).toStrictEqual([clientRead(true), recordsRead(key)]);
    expect(asked.slice(3)).toStrictEqual([kept(code, before)]);
  });

  it('a read takes no lock unless asked, and gives the release’s questions alone', async () => {
    const { tx, asked } = recording([row(definition.version, { [code]: VALUE, extra: VALUE })]);
    expect(await read(tx, CLIENT)).toMatchObject({
      version: definition.version,
      recordId: RECORD,
      revision: 1,
      answers: { [code]: VALUE },
    });
    expect((await read(tx, CLIENT, { lock: true }))?.answers).toStrictEqual({ [code]: VALUE });
    const records = recordsRead(key);
    expect(asked).toStrictEqual([clientRead(false), records, clientRead(true), records]);
  });

  it('a record of a release this build lacks stands above the others and takes no answer', async () => {
    const later = row('made-up-later-release', { [code]: VALUE }, 'later');
    const { tx } = recording([later, row(definition.version)]);
    const held = await read(tx, CLIENT);
    expect(held).toMatchObject({ version: 'made-up-later-release', recordId: 'later' });
    // The brand voice read gives such a record's fields as they are; the website read gives none.
    expect(held?.answers).toStrictEqual(key === 'brand_voice' ? { [code]: VALUE } : {});
    expect(await save(tx, answer)).toMatchObject({
      ok: false,
      refusal: { code: 'VOICE_ANSWER_REFUSED', names: [code] },
    });
  });
});
