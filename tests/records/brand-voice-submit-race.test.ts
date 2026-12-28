// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: Answers saved while a submit runs, each on its own connection: an answer held open is in the snapshot, a submit held open leaves the answer after it, four answers and a submit at once agree with the revision the submission names; an archive held open refuses the waiting submit; two submits of one operation through the envelope, the second waiting on the operation lock and answered as a replay; one submission per person and operation, refused as a conflict the envelope retries; the application role never updates or deletes a submission.
/* eslint-disable max-lines-per-function -- one suite on one database, its cases in order */
//
// Answers saved while a submit runs, each writer on its own connection. A submit locks the
// client row before it reads the answers, as every answer does before it writes, so an answer
// is either wholly in the snapshot or wholly after it. The first two proofs are ordered by what
// the database reports, never by a sleep: an answer held open makes the submit wait, and its
// value is in the snapshot; a submit held open makes the answer wait, and its value is not.
// Then four answers and a submit at once: each answer is in the snapshot exactly when its
// change's revision is at or below the revision the submission names. An archive held open
// makes the submit wait, and once it commits the submit is refused with nothing written. Two
// submits of one operation through the envelope: the second waits on the operation lock and
// replays the first. The table keeps one submission per person and operation, refused as a
// conflict the envelope retries; the application role never changes or removes one.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isCommandRefusal } from '../../packages/core-commands/src/commands/refusal.ts';
import {
  isRetryableViolation,
  type CommandResult,
} from '../../packages/core-commands/src/commands/register-store.ts';
import {
  connect,
  type BusinessId,
  type TenantQuery,
} from '../../packages/core-records/src/tenancy/database.ts';
import { installTaskSpine } from '../../packages/core-records/src/tasks/install.ts';
import { saveVoiceAnswer } from '../../packages/core-records/src/voice/answers-store.ts';
import { submitVoiceQuestionnaire } from '../../packages/core-records/src/voice/submissions-store.ts';
import { VOICE_V5 } from '../../packages/core-records/src/voice/index.ts';
import {
  createFreshDatabase,
  databaseUrlFromEnvironment,
  type FreshDatabase,
} from '../support/fresh-database.ts';
import { hold, waitingOn } from '../support/lock-waits.ts';
import { insertActor, insertBusiness, insertPerson } from '../identity/fixture.ts';
import { holdClient, sendOwn, submitBody, submitterFor } from './brand-voice-submit-racers.ts';

const serverUrl = databaseUrlFromEnvironment();

if (serverUrl === undefined) {
  console.warn('brand voice submit race: DATABASE_URL is unset, so nothing below ran.');
}

const READY_AT = Math.ceil((VOICE_V5.questions.length * 80) / 100);
const CODES = VOICE_V5.questions.slice(0, READY_AT).map((question) => question.code);
const noted = (note: string): Record<string, string> => ({ main: '', followup: '', note });

interface Submission {
  readonly id: string;
  readonly revision: number;
  readonly answers: Record<string, unknown>;
}

describe.skipIf(serverUrl === undefined)('brand voice answers saved while a submit runs', () => {
  let db: FreshDatabase;
  let businessId: string;
  let actorId: string;

  const answerIn = async (
    tx: TenantQuery,
    clientId: string,
    code: string,
    note: string,
  ): Promise<string> => {
    const saved = await saveVoiceAnswer(tx, {
      clientId,
      version: VOICE_V5.version,
      questionCode: code,
      value: noted(note),
      actorId,
      operationId: randomUUID(),
    });
    return saved.ok ? 'ok' : saved.refusal.code;
  };

  const submitIn = async (tx: TenantQuery, clientId: string): Promise<string> => {
    const submitted = await submitVoiceQuestionnaire(tx, {
      clientId,
      actorId,
      operationId: randomUUID(),
    });
    return submitted.ok ? submitted.submissionId : submitted.refusal.code;
  };

  /** One write on a connection of its own, closed after. */
  const own = async <T>(work: (tx: TenantQuery) => Promise<T>): Promise<T> => {
    const connection = connect(db.appUrl, { source: 'racer' });
    try {
      return await connection.withBusiness(businessId as BusinessId, work);
    } finally {
      await connection.close();
    }
  };

  /** A client of the business with the questions a submit needs answered, each a note. */
  const readyClient = async (): Promise<string> =>
    await db.app.withBusiness(businessId, async (tx) => {
      const [row] = await tx.query<{ readonly id: string }>(
        `insert into public.clients (business_id, id, name, created_by_actor_id)
         values ($1, gen_random_uuid(), $2, $3) returning id::text as id`,
        [businessId, `Submit Race ${randomUUID().slice(0, 6)}`, actorId],
      );
      const clientId = String(row?.id);
      for (const code of CODES) {
        // oxlint-disable-next-line no-await-in-loop -- one answer after another
        expect(await answerIn(tx, clientId, code, `Before ${code}`)).toBe('ok');
      }
      return clientId;
    });

  const submissionOf = async (submissionId: string): Promise<Submission> => {
    const [row] = await db.admin.execute<Submission>(
      `select id::text as id, record_revision::int as revision, answers
         from public.questionnaire_submissions where id = $1`,
      [submissionId],
    );
    if (row === undefined) throw new Error(`no submission ${submissionId}`);
    return row;
  };

  const currentAnswer = async (clientId: string, code: string): Promise<unknown> => {
    const [row] = await db.admin.execute<{ readonly value: unknown }>(
      `select r.data -> $2 as value from public.record_links l
         join public.records r on r.id = l.to_record_id
        where l.link_type = 'brand_voice' and l.from_record_id = $1`,
      [clientId, code],
    );
    return row?.value;
  };

  beforeAll(async () => {
    db = await createFreshDatabase({ part: 'bs' });
    businessId = await insertBusiness(db.app, 'submit-race');
    actorId = await db.app.withBusiness(businessId, async (tx) => {
      await installTaskSpine(tx);
      return await insertActor(tx, await insertPerson(tx, 'Ada'));
    });
  }, 90_000);
  afterAll(async () => {
    await db?.drop();
  });

  it('an answer held open makes the submit wait on the client row, and once it commits its value is in the snapshot', async () => {
    const clientId = await readyClient();
    const code = CODES[0] ?? '';
    const holder = await hold(db.appUrl, businessId, async (tx) => {
      expect(await answerIn(tx, clientId, code, 'Held answer')).toBe('ok');
    });
    try {
      const submitting = own(async (tx) => await submitIn(tx, clientId));
      await waitingOn(db.admin, 'transactionid', 'public.clients');
      await holder.letGo();
      const snapshot = await submissionOf(await submitting);
      expect(snapshot.answers[code]).toEqual(noted('Held answer'));
      expect(Object.keys(snapshot.answers)).toHaveLength(READY_AT);
    } finally {
      await holder.letGo().catch(() => null);
    }
  });

  it('a submit held open makes an answer wait on the client row, and the answer lands after the snapshot, not in it', async () => {
    const clientId = await readyClient();
    const code = CODES[1] ?? '';
    let submissionId = '';
    const holder = await hold(db.appUrl, businessId, async (tx) => {
      submissionId = await submitIn(tx, clientId);
    });
    try {
      const answering = own(async (tx) => await answerIn(tx, clientId, code, 'Late answer'));
      await waitingOn(db.admin, 'transactionid', 'public.clients');
      await holder.letGo();
      expect(await answering).toBe('ok');
    } finally {
      await holder.letGo().catch(() => null);
    }
    const snapshot = await submissionOf(submissionId);
    expect(snapshot.answers[code]).toEqual(noted(`Before ${code}`));
    expect(await currentAnswer(clientId, code)).toEqual(noted('Late answer'));
  });

  it('four answers and a submit at once: each answer is in the snapshot exactly when its change is at or below the revision the submission names', async () => {
    const clientId = await readyClient();
    const raced = CODES.slice(2, 6);
    const [submissionId, ...answered] = await Promise.all([
      own(async (tx) => await submitIn(tx, clientId)),
      ...raced.map(
        async (code) => await own(async (tx) => await answerIn(tx, clientId, code, 'Raced')),
      ),
    ]);
    expect(answered).toEqual(raced.map(() => 'ok'));
    const snapshot = await submissionOf(String(submissionId));
    const changes = await db.admin.execute<{ readonly code: string; readonly revision: number }>(
      `select c.field_key as code, c.revision::int as revision
         from public.record_field_changes c
         join public.record_links l on l.to_record_id = c.record_id
        where l.from_record_id = $1 and c.field_key = any($2::text[])
          and c.new_value = $3::text::jsonb`,
      [clientId, raced, JSON.stringify(noted('Raced'))],
    );
    expect(changes.map((change) => change.code).toSorted()).toEqual([...raced].toSorted());
    for (const change of changes) {
      const expected =
        change.revision <= snapshot.revision ? noted('Raced') : noted(`Before ${change.code}`);
      expect(snapshot.answers[change.code], change.code).toEqual(expected);
    }
  });

  it('an archive held open makes a submit wait on the client row, and once it commits the submit is refused CLIENT_ARCHIVED with nothing written', async () => {
    const clientId = await readyClient();
    const holder = await hold(db.appUrl, businessId, async (tx) => {
      await tx.query(
        'update public.clients set archived_at = now(), archived_by_actor_id = $2 where id = $1',
        [clientId, actorId],
      );
    });
    try {
      const submitting = own(async (tx) => await submitIn(tx, clientId));
      await waitingOn(db.admin, 'transactionid', 'public.clients');
      await holder.letGo();
      expect(await submitting).toBe('CLIENT_ARCHIVED');
    } finally {
      await holder.letGo().catch(() => null);
    }
    const [row] = await db.admin.execute<{ readonly n: number }>(
      'select count(*)::int as n from public.questionnaire_submissions where client_id = $1',
      [clientId],
    );
    expect(row?.n).toBe(0);
  });

  it('two submits of one operation on two connections: the second waits on the operation lock, not the client row, and answers the first submission as a replay', async () => {
    const clientId = await readyClient();
    const { member: cara } = await submitterFor(db.app, businessId, clientId);
    const body = submitBody(clientId);
    const holder = await holdClient(db.appUrl, businessId, clientId);
    let first: Promise<CommandResult> | undefined;
    let second: Promise<CommandResult> | undefined;
    try {
      first = sendOwn(db.appUrl, businessId, cara, body);
      await waitingOn(db.admin, 'transactionid', 'public.clients');
      second = sendOwn(db.appUrl, businessId, cara, body);
      // Before the client row a submit asks for one exclusive advisory lock: the operation's.
      await waitingOn(db.admin, 'advisory', 'pg_advisory_xact_lock(');
    } finally {
      await holder.letGo();
    }
    const answers = await Promise.all([first, second]);
    const ids = answers.map((answer) =>
      answer === undefined || isCommandRefusal(answer) ? answer : answer.detail['submissionId'],
    );
    expect(typeof ids[0]).toBe('string');
    expect(ids[1]).toBe(ids[0]);
    const [row] = await db.admin.execute(
      `select (select count(*)::int from public.questionnaire_submissions
                where client_id = $1 and operation_id = $2) as submissions,
              (select array_agg(outcome order by seq) from public.audit_events
                where command = 'questionnaire.submit' and operation_id = $2) as events`,
      [clientId, body.operationId],
    );
    expect(row).toStrictEqual({ submissions: 1, events: ['applied', 'replayed'] });
  });

  it('the table refuses a second submission by one person under one operation, as a conflict the envelope retries into a replay', async () => {
    const clientId = await readyClient();
    const operationId = randomUUID();
    const first = await own(
      async (tx) => await submitVoiceQuestionnaire(tx, { clientId, actorId, operationId }),
    );
    expect(first.ok).toBe(true);
    const again = await own(
      async (tx) => await submitVoiceQuestionnaire(tx, { clientId, actorId, operationId }),
    ).then(
      () => 'ran',
      (error: unknown) => error,
    );
    expect((again as { code?: unknown }).code).toBe('23505');
    expect(isRetryableViolation(again)).toBe(true);
  });

  it('the application role adds a submission and is refused changing or removing one', async () => {
    const clientId = await readyClient();
    const submissionId = await own(async (tx) => await submitIn(tx, clientId));
    expect((await submissionOf(submissionId)).answers).not.toEqual({});
    for (const statement of [
      `update public.questionnaire_submissions set answers = '{}'::jsonb where id = $1`,
      'delete from public.questionnaire_submissions where id = $1',
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- one statement after another
      const refused = await own(async (tx) => await tx.query(statement, [submissionId])).then(
        () => 'ran',
        (error: unknown) => String((error as { code?: unknown }).code),
      );
      expect(refused, statement).toBe('42501');
    }
    expect(Object.keys((await submissionOf(submissionId)).answers)).toHaveLength(READY_AT);
  });
});
