// SPDX-License-Identifier: AGPL-3.0-only
//
// #3885: both forms list a client's submissions through one read. This holds what each asks and
// answers: its own form alone, newest first, and the answers only when they are asked for.
// Written against the two separate copies and green on them. No database: the transaction
// answers with the rows below.

import { describe, expect, it } from 'vitest';
import type { TenantQuery } from '../../packages/core-records/src/index.ts';
import { listVoiceSubmissions } from '../../packages/core-records/src/voice/submissions-store.ts';
import { listWebsiteSubmissions } from '../../packages/core-records/src/voice/website-submissions.ts';

const ANSWERS = { q_made_up: { main: 'Made-up answer', followup: '', note: '' } };
const COPIED = {
  id: 'two',
  version: 'made-up-v2',
  actor: 'actor',
  at: '2026-12-02T03:04:05.123456Z',
  copied_from: 'voice_app',
  copied_at: '2026-12-03T00:00:00.000000Z',
};
const GIVEN = { ...COPIED, id: 'one', version: 'made-up-v1', copied_from: null, copied_at: null };

/** A transaction that answers the rows, with the one statement asked, its values in place. */
function recording(rows: readonly unknown[]) {
  const asked: string[] = [];
  const query = (sql: string, values: readonly unknown[]) => {
    const placed = sql.replaceAll(/\$(\d+)/gu, (_, n: string) => {
      const value = values[Number(n) - 1];
      return typeof value === 'string' ? `'${value}'` : String(value);
    });
    asked.push(placed.replaceAll(/\s+/gu, ' ').trim());
    return Promise.resolve(rows);
  };
  return { tx: { businessId: 'business', query } as unknown as TenantQuery, asked };
}

const statement = (form: string, withAnswers: boolean): string =>
  `select s.id::text as id, s.version, s.submitted_by_actor_id::text as actor,
     to_char(s.submitted_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as at,
     s.copied_from,
     to_char(s.copied_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as copied_at,
     case when ${String(withAnswers)} then s.answers end as answers
   from public.questionnaire_submissions s
   where s.business_id = 'business' and s.client_id = 'client'::uuid and s.form = '${form}'
   order by s.submitted_at desc, s.id desc`.replaceAll(/\s+/gu, ' ');

const read = (row: typeof COPIED | typeof GIVEN) => ({
  submissionId: row.id,
  version: row.version,
  submittedBy: row.actor,
  submittedAt: row.at,
  copiedFrom: row.copied_from,
  copiedAt: row.copied_at,
});

describe.each([
  ['brand_voice', listVoiceSubmissions],
  ['website_onboarding', listWebsiteSubmissions],
] as const)('%s submissions', (form, list) => {
  it('are asked for by their own form and read without answers', async () => {
    const { tx, asked } = recording([
      { ...COPIED, answers: null },
      { ...GIVEN, answers: null },
    ]);
    expect(await list(tx, 'client', false)).toStrictEqual([read(COPIED), read(GIVEN)]);
    expect(asked).toStrictEqual([statement(form, false)]);
  });

  it('carry their answers when asked, and an empty set for a row without any', async () => {
    const { tx, asked } = recording([
      { ...COPIED, answers: ANSWERS },
      { ...GIVEN, answers: null },
    ]);
    expect(await list(tx, 'client', true)).toStrictEqual([
      { ...read(COPIED), answers: ANSWERS },
      { ...read(GIVEN), answers: {} },
    ]);
    expect(asked).toStrictEqual([statement(form, true)]);
  });
});
