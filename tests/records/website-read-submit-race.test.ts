// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: Two distinct database backends hold a real website answers reply while the final required answer and submission commit. The older read omits the late submission; the next read has ready progress and the committed answer snapshot.
/* eslint-disable max-lines-per-function -- one deterministic two-connection schedule on one database */

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { executeRead } from '../../packages/core-commands/src/reads/execute.ts';
import {
  connect,
  type Database,
  type TransactionQuery,
} from '../../packages/core-records/src/tenancy/database.ts';
import { saveWebsiteAnswer } from '../../packages/core-records/src/voice/website-store.ts';
import { submitWebsiteQuestionnaire } from '../../packages/core-records/src/voice/website-submissions.ts';
import {
  WEBSITE_V1,
  websiteQuestionShows,
  websiteReadiness,
  type VoiceAnswer,
} from '../../packages/core-records/src/voice/index.ts';
import {
  createFreshDatabase,
  databaseUrlFromEnvironment,
  type FreshDatabase,
} from '../support/fresh-database.ts';
import { addClient, enrol, grantTo, installSpine, type Member } from '../commands/fixture.ts';
import { insertBusiness } from '../identity/fixture.ts';

const serverUrl = databaseUrlFromEnvironment();
const FINAL = WEBSITE_V1.questions.find((question) => question.sourceId === 'w-facts-phone');
if (FINAL === undefined) throw new Error('the required phone question is missing');
const finalCode = FINAL.code;
const said = (main: string | readonly string[]): VoiceAnswer => ({
  main: typeof main === 'string' ? main : [...main],
  followup: '',
  note: '',
});

function meeting(question: (typeof WEBSITE_V1.questions)[number]): VoiceAnswer {
  if (question.linkHosts.length > 0) return said('https://drive.google.com/drive/folders/madeup');
  if (question.control.kind === 'repeatable-fields')
    return said([question.control.fields.map((field) => `${field}: Made-up`).join('\n')]);
  if (question.kind === 'yn') return said('No');
  if (question.kind === 'pick') return said(question.options[0]?.code ?? '');
  if (question.kind === 'tick') return said([question.options[0]?.code ?? '']);
  return said('Made-up answer');
}

function requiredAnswers(): Record<string, VoiceAnswer> {
  const held: Record<string, VoiceAnswer> = {};
  for (let round = 0; round < 6; round += 1) {
    for (const question of WEBSITE_V1.questions) {
      if (
        question.required &&
        question.fallbackFor === null &&
        held[question.code] === undefined &&
        websiteQuestionShows(WEBSITE_V1, held, question.code)
      )
        held[question.code] = meeting(question);
    }
  }
  return held;
}

if (serverUrl === undefined) {
  console.warn('website read/submit race: DATABASE_URL is unset, so nothing below ran.');
}

describe.skipIf(serverUrl === undefined)(
  'website questionnaire answers and submissions read together',
  () => {
    let db: FreshDatabase;
    let writer: Database;
    let businessId: string;
    let reader: Member;

    beforeAll(async () => {
      db = await createFreshDatabase({ part: 'website_read_submit' });
      businessId = await insertBusiness(db.app, 'website-read-submit');
      await installSpine(db.app, businessId);
      reader = await enrol(db.app, businessId, 'Questionnaire reader');
      await db.app.withBusiness(businessId, async (tx) => {
        await grantTo(tx, reader, 'read', undefined, false, 'questionnaire');
      });
      writer = connect(db.appUrl, { source: 'questionnaire-race-writer' });
    });

    afterAll(async () => {
      await writer?.close();
      await db?.drop();
    });

    it('a website submit committed after the answers were read is omitted until the next ready read', async () => {
      const clientId = randomUUID();
      const complete = requiredAnswers();
      const before = { ...complete };
      delete before[finalCode];
      expect(websiteReadiness(WEBSITE_V1, before)).toMatchObject({ remaining: 1, ready: false });
      expect(websiteReadiness(WEBSITE_V1, complete)).toMatchObject({ remaining: 0, ready: true });
      await addClient(db.app, businessId, clientId, reader);
      let recordId = '';
      const answer = async (
        tx: TransactionQuery,
        code: string,
        value: VoiceAnswer,
      ): Promise<void> => {
        const saved = await saveWebsiteAnswer(tx, {
          clientId,
          version: WEBSITE_V1.version,
          questionCode: code,
          value,
          actorId: reader.actorId,
          operationId: randomUUID(),
        });
        if (!saved.ok) throw new Error(`answer refused: ${saved.refusal.code}`);
        recordId = saved.recordId;
      };
      await db.app.withBusiness(businessId, async (tx) => {
        for (const [code, value] of Object.entries(before)) {
          // oxlint-disable-next-line no-await-in-loop -- prepare one client's answers atomically
          await answer(tx, code, value);
        }
      });

      let heldReplies = 0;
      let readerPid: number | undefined;
      let writerPid: number | undefined;
      let submissionId = '';
      const observed: Database = {
        ...db.app,
        async withBusiness(business, run, options) {
          return await db.app.withBusiness(
            business,
            async (tx) => {
              const [backend] = await tx.query<{ pid: number }>('select pg_backend_pid() as pid');
              readerPid = backend?.pid;
              const wrapped: TransactionQuery = {
                ...tx,
                async query<Row>(
                  text: string,
                  parameters?: readonly unknown[],
                ): Promise<readonly Row[]> {
                  const rows = await tx.query<Row>(text, parameters);
                  // Hold the real answers reply. Every SQL statement still runs on Postgres.
                  if (
                    rows.some(
                      (row) =>
                        typeof row === 'object' &&
                        row !== null &&
                        'id' in row &&
                        row.id === recordId &&
                        'data' in row,
                    )
                  ) {
                    heldReplies += 1;
                    await writer.withBusiness(businessId, async (writing) => {
                      const [other] = await writing.query<{ pid: number }>(
                        'select pg_backend_pid() as pid',
                      );
                      writerPid = other?.pid;
                      await answer(writing, finalCode, said('Made-up answer'));
                      const submitted = await submitWebsiteQuestionnaire(writing, {
                        clientId,
                        actorId: reader.actorId,
                        operationId: randomUUID(),
                      });
                      if (!submitted.ok)
                        throw new Error(`submit refused: ${submitted.refusal.code}`);
                      submissionId = submitted.submissionId;
                    });
                  }
                  return rows;
                },
              };
              return await run(wrapped);
            },
            options,
          );
        },
      };

      const request = {
        read: 'questionnaire.get',
        form: 'website_onboarding',
        clientId,
        snapshots: true,
        history: false,
      } as const;
      const raced = await executeRead(observed, businessId, reader.presented, request);
      expect(heldReplies).toBe(1);
      expect(readerPid).toBeTypeOf('number');
      expect(writerPid).toBeTypeOf('number');
      expect(writerPid).not.toBe(readerPid);
      expect(raced).toMatchObject({
        questionnaire: {
          progress: { remaining: 1, ready: false },
          submissions: [],
        },
      });

      const next = await executeRead(db.app, businessId, reader.presented, request);
      expect(next).toMatchObject({
        questionnaire: {
          progress: { remaining: 0, ready: true },
          submissions: [{ submissionId, answers: complete }],
        },
      });
    });
  },
);
