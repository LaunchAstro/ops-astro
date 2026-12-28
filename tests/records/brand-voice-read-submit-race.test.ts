// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: A real questionnaire.get read holds its answers reply while another connection completes the answers and submits. The late submission is absent beside older progress, then appears with ready progress on the next read.
/* eslint-disable max-lines-per-function -- one deterministic two-connection schedule on one database */

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { executeRead } from '../../packages/core-commands/src/reads/execute.ts';
import {
  connect,
  type Database,
  type TransactionQuery,
} from '../../packages/core-records/src/tenancy/database.ts';
import { saveVoiceAnswer } from '../../packages/core-records/src/voice/answers-store.ts';
import { submitVoiceQuestionnaire } from '../../packages/core-records/src/voice/submissions-store.ts';
import { VOICE_V5 } from '../../packages/core-records/src/voice/index.ts';
import {
  createFreshDatabase,
  databaseUrlFromEnvironment,
  type FreshDatabase,
} from '../support/fresh-database.ts';
import { addClient, enrol, grantTo, installSpine, type Member } from '../commands/fixture.ts';
import { insertBusiness } from '../identity/fixture.ts';

const serverUrl = databaseUrlFromEnvironment();
const READY_AT = Math.ceil((VOICE_V5.questions.length * 80) / 100);
const CODES = VOICE_V5.questions.slice(0, READY_AT).map((question) => question.code);
const noted = (note: string) => ({ main: '', followup: '', note });

if (serverUrl === undefined) {
  console.warn('brand voice read/submit race: DATABASE_URL is unset, so nothing below ran.');
}

describe.skipIf(serverUrl === undefined)(
  'questionnaire answers and submissions read together',
  () => {
    let db: FreshDatabase;
    let writer: Database;
    let businessId: string;
    let reader: Member;

    beforeAll(async () => {
      db = await createFreshDatabase({ part: 'voice_read_submit' });
      businessId = await insertBusiness(db.app, 'voice-read-submit');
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

    it('a submit committed after the answers were read is not listed beside their older progress', async () => {
      const clientId = randomUUID();
      await addClient(db.app, businessId, clientId, reader);
      let recordId = '';
      const answer = async (tx: TransactionQuery, code: string): Promise<void> => {
        const saved = await saveVoiceAnswer(tx, {
          clientId,
          version: VOICE_V5.version,
          questionCode: code,
          value: noted('Made-up answer'),
          actorId: reader.actorId,
          operationId: randomUUID(),
        });
        if (!saved.ok) throw new Error(`answer refused: ${saved.refusal.code}`);
        recordId = saved.recordId;
      };
      await db.app.withBusiness(businessId, async (tx) => {
        for (const code of CODES.slice(0, -1)) {
          // oxlint-disable-next-line no-await-in-loop -- prepare one client's answers atomically
          await answer(tx, code);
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
                      await answer(writing, CODES.at(-1) ?? '');
                      const submitted = await submitVoiceQuestionnaire(writing, {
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
          progress: { answered: READY_AT - 1, ready: false },
          submissions: [],
        },
      });

      const next = await executeRead(db.app, businessId, reader.presented, request);
      expect(next).toMatchObject({
        questionnaire: {
          progress: { answered: READY_AT, ready: true },
          submissions: [
            { submissionId, answers: { [CODES.at(-1) ?? '']: noted('Made-up answer') } },
          ],
        },
      });
    });
  },
);
