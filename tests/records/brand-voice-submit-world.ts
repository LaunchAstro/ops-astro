// SPDX-License-Identifier: AGPL-3.0-only
//
// What the brand voice submission proofs add to `brand-voice-world.ts`: a submit over the person
// route, a client's answers filled to a count through the answer store itself (the voice app
// counts a note as an answer), the submissions a caller reads back, and the stored submissions
// and audit events a refusal must leave alone. Every name and answer is made up.

import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import { saveVoiceAnswer } from '../../packages/core-records/src/voice/answers-store.ts';
import { VOICE_V5 } from '../../packages/core-records/src/voice/index.ts';
import type { Answer } from '../acceptance/world.ts';
import { as, harness, outcome } from '../authority/c32-clients-world.ts';
import { VERSION, said } from './brand-voice-world.ts';

type Key = 'alpha' | 'bravo';

const businessOf = (key: Key): string =>
  key === 'alpha' ? harness.world.alpha : harness.world.bravo;

/** 80 percent of v5's 146 questions, rounded up: the answers a submit needs. */
export const READY_AT: number = Math.ceil((VOICE_V5.questions.length * 80) / 100);

/** The question codes a fill answers, in the definition's order. */
export const filledCodes = (count: number): readonly string[] =>
  VOICE_V5.questions.slice(0, count).map((question) => question.code);

/**
 * The first `count` questions answered for a client by `actorId`, each a note only (an answer
 * the voice app counts), through the answer store in one transaction. `marker` goes in every
 * note, so a read can be searched for it.
 */
export async function fill(
  clientId: string,
  count: number,
  actorId: string,
  marker: string,
  key: Key = 'alpha',
): Promise<void> {
  await harness.world.db.app.withBusiness(businessOf(key), async (tx) => {
    for (const code of filledCodes(count)) {
      // oxlint-disable-next-line no-await-in-loop -- one answer after another, in one transaction
      const saved = await saveVoiceAnswer(tx, {
        clientId,
        version: VERSION,
        questionCode: code,
        value: said('', '', `${marker} ${code}`),
        actorId,
        operationId: randomUUID(),
      });
      if (!saved.ok) throw new Error(`fill ${code}: ${saved.refusal.code}`);
    }
  });
}

export interface SubmitOptions {
  readonly token?: string;
  readonly key?: Key;
  readonly operationId?: string;
}

/** `questionnaire.submit` over the person route. */
export const submit = async (clientId: unknown, options: SubmitOptions = {}): Promise<Answer> =>
  await as(
    '/questionnaire/submit',
    { operationId: options.operationId ?? randomUUID(), clientId },
    options.token ?? harness.world.ada.token,
    options.key ?? 'alpha',
  );

/** The submissions a caller reads through `questionnaire.get`, snapshots only when asked. */
export async function submissionsOf(
  clientId: string,
  token: string,
  key: Key = 'alpha',
  snapshots = false,
): Promise<readonly Record<string, unknown>[]> {
  const read = await as(
    '/questionnaire/get',
    snapshots ? { clientId, snapshots: true } : { clientId },
    token,
    key,
  );
  expect(outcome(read), `questionnaire.get ${clientId}`).toEqual({ status: 200, code: 'ok' });
  const questionnaire = read.body['questionnaire'] as Record<string, unknown>;
  return questionnaire['submissions'] as readonly Record<string, unknown>[];
}

/** Every submission of every business, as one digest: a refusal leaves it unchanged. */
export async function submissionsStored(): Promise<string> {
  const [row] = await harness.world.db.admin.execute<{ readonly digest: string }>(
    `select md5(coalesce(string_agg(t::text, '|' order by t::text), '')) as digest
       from public.questionnaire_submissions t`,
  );
  return String(row?.digest);
}

/** How many submissions a client has, read from the table itself. */
export async function submissionCount(clientId: string): Promise<number> {
  const [row] = await harness.world.db.admin.execute<{ readonly n: number }>(
    'select count(*)::int as n from public.questionnaire_submissions where client_id = $1',
    [clientId],
  );
  return row?.n ?? -1;
}

/** The audit events one operation wrote, with their whole rows as text for a search. */
export async function auditOf(
  operationId: string,
): Promise<{ readonly outcomes: readonly string[]; readonly text: string }> {
  const rows = await harness.world.db.admin.execute<Record<string, unknown>>(
    `select a.* from public.audit_events a
      where a.command = 'questionnaire.submit' and a.operation_id = $1 order by a.seq`,
    [operationId],
  );
  return { outcomes: rows.map((row) => String(row['outcome'])), text: JSON.stringify(rows) };
}
