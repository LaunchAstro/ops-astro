// SPDX-License-Identifier: AGPL-3.0-only
//
// #3885: a copy, a sections copy, a website copy and an upgrade each write many answers at once and
// keep each one's change. This holds the rows they keep, whether sent one by one or in one
// statement: the record, the question, the value before (none for a new record, the held one when
// an answer replaces it), the value after, the revision, by whom and under which operation.
// Written against the four separate copies and green on them. No database: each statement is read
// into the rows it would insert.

import { describe, expect, it } from 'vitest';
import type { TenantQuery } from '../../packages/core-records/src/index.ts';
import { importVoiceSections } from '../../packages/core-records/src/voice/import-sections-store.ts';
import { importVoiceSpace } from '../../packages/core-records/src/voice/import-store.ts';
import { VOICE_V5 } from '../../packages/core-records/src/voice/index.ts';
import { upgradeVoiceAnswers } from '../../packages/core-records/src/voice/upgrade-store.ts';
import {
  prepareWebsiteImport,
  writeWebsiteImport,
} from '../../packages/core-records/src/voice/website-import.ts';
import { laterVoiceRelease } from './brand-voice-upgrade-releases.ts';
import { ROADMAP_QUESTIONS, roadmapOf } from './voice-import-sections-world.ts';
import { websiteSection } from './website-import-world.ts';

type Values = readonly unknown[];
interface Kept {
  readonly record: unknown;
  readonly key: unknown;
  readonly before: unknown;
  readonly after: unknown;
  readonly by: Values;
}

const parsed = (value: unknown): Readonly<Record<string, unknown>> =>
  JSON.parse(String(value)) as Readonly<Record<string, unknown>>;

/** The rows one insert into the change history keeps, sent as one row or as a list of keys. */
function rowsKept(sql: string, values: Values): readonly Kept[] {
  const at = (n: string | undefined): unknown => values[Number(n) - 1];
  const list =
    /select \$1, \$(\d+)::uuid, k\.key, (?:null|\$(\d+)::text::jsonb -> k\.key), \$(\d+)::text::jsonb -> k\.key, \$(\d+), \$(\d+), \$(\d+) from unnest\(\$(\d+)::text\[\]\)/u.exec(
      sql.replaceAll(/\s+/gu, ' '),
    );
  if (list === null) {
    const [, record, key, before, after, ...by] = values;
    return [
      { record, key, before: before === null ? null : parsed(before), after: parsed(after), by },
    ];
  }
  const [, record, before, after, revision, actor, operation, keys] = list;
  return (at(keys) as readonly string[]).map((key) => ({
    record: at(record),
    key,
    before: before === undefined ? null : (parsed(at(before))[key] ?? null),
    after: parsed(at(after))[key],
    by: [at(revision), at(actor), at(operation)],
  }));
}

/** A transaction holding one brand voice record, or none, that gathers the history rows kept. */
function world(held?: Readonly<Record<string, unknown>>) {
  const kept: Kept[] = [];
  const answer = (sql: string, values: Values): readonly unknown[] => {
    if (sql.includes('from public.clients c')) return [{ archived: false }];
    if (sql.includes('from public.live_record_links l'))
      return held === undefined ? [] : [{ id: 'held', data: held, revision: '4' }];
    if (sql.includes('insert into public.records ')) return [{ id: 'made', revision: '1' }];
    if (sql.includes('update records set'))
      return [{ revision: '5', changed: Object.keys(parsed(values[2])).toSorted() }];
    if (sql.includes('insert into public.record_field_changes'))
      kept.push(...rowsKept(sql, values));
    return [];
  };
  const query = (sql: string, values: Values = []) => Promise.resolve(answer(sql, values));
  return { tx: { businessId: 'business', query } as unknown as TenantQuery, kept };
}

const by = { clientId: 'client', actorId: 'actor', operationId: 'operation' };
const said = (main: string) => ({ main, followup: '', note: '' });

/** The rows expected for these new values, in the order of their keys. */
const expected = (
  record: string,
  after: Readonly<Record<string, unknown>>,
  before: Readonly<Record<string, unknown>> = {},
): readonly Kept[] =>
  Object.keys(after)
    .toSorted()
    .map((key) => ({
      record,
      key,
      before: before[key] ?? null,
      after: after[key],
      by: [5, 'actor', 'operation'],
    }));

const inOrder = (rows: readonly Kept[]): readonly Kept[] =>
  rows.toSorted((one, other) => String(one.key).localeCompare(String(other.key), 'en'));

const [one = '', two = ''] = VOICE_V5.questions
  .filter(({ kind, control }) => kind === 'short' && control.kind === 'default')
  .map(({ code }) => code);

describe('every answer written at once has its change kept', () => {
  it('a space copied: each answer and the unmapped list, from nothing', async () => {
    const { tx, kept } = world();
    const answers = { [one]: said('One'), [two]: said('Two') };
    const unmapped = [{ code: 'old', question: 'Made up?', answer: 'Yes' }];
    const copy = { ...by, answers, unmapped, submittedAt: null, apply: true };
    expect(await importVoiceSpace(tx, copy)).toMatchObject({ ok: true, answers: 2 });
    expect(inOrder(kept)).toStrictEqual(
      inOrder(expected('made', { ...answers, voice_app_unmapped: unmapped })),
    );
  });

  it('a roadmap copied over a blank answer: the blank is the value before', async () => {
    const [blank, fresh] = ROADMAP_QUESTIONS;
    const before = { [String(blank?.code)]: said('') };
    const { tx, kept } = world({ questionnaire_version: VOICE_V5.version, ...before });
    const roadmap = roadmapOf('Made up', 2).answers;
    const copy = { ...by, roadmap, consents: [], answeredFirst: new Set<string>(), apply: true };
    expect(await importVoiceSections(tx, copy)).toMatchObject({ roadmap: { copied: 2, kept: 0 } });
    const after = {
      [String(blank?.code)]: roadmap[String(blank?.sourceId)],
      [String(fresh?.code)]: roadmap[String(fresh?.sourceId)],
    };
    expect(inOrder(kept)).toStrictEqual(inOrder(expected('held', after, before)));
  });

  it('website answers copied: each from nothing, and none for an empty draft', async () => {
    const { tx, kept } = world();
    const section = websiteSection();
    for (const answers of [{}, section.answers]) {
      // oxlint-disable-next-line no-await-in-loop -- the empty draft first, then the filled one
      const prepared = await prepareWebsiteImport(tx, 'client', { ...section, answers });
      if (!prepared.ok || prepared.plan === null) throw new Error('the section was not taken');
      expect(kept).toStrictEqual([]);
      // oxlint-disable-next-line no-await-in-loop -- as above
      await writeWebsiteImport(tx, prepared.plan, by);
    }
    expect(inOrder(kept)).toStrictEqual(inOrder(expected('made', section.answers)));
  });

  it('an upgrade: each carried answer from nothing on the new record', async () => {
    const answers = { [one]: said('One'), [two]: said('Two') };
    const { tx, kept } = world({ questionnaire_version: VOICE_V5.version, ...answers });
    const upgrade = { ...by, toVersion: laterVoiceRelease() };
    expect(await upgradeVoiceAnswers(tx, upgrade)).toMatchObject({ ok: true, carried: 2 });
    expect(inOrder(kept)).toStrictEqual(inOrder(expected('made', answers)));
  });
});
