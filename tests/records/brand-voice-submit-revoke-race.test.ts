// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: A brand voice submit racing the end of the submitter's authority, each writer on its own connection through the command envelope: a revoke or an access end sent while the submit waits on the client row queues behind it, the submission is kept and the next submit is refused; a revoke holding the access lock refuses the waiting submit at its door with nothing written; a grant that lapses during the wait is caught at commit and the submission, operation and applied event roll back.
/* eslint-disable max-lines-per-function -- one suite on one database, its cases in order */
//
// A brand voice submit racing the end of the submitter's authority, each writer on its own
// connection and through the command envelope. The submit holds the business's access lock
// shared from its door to its commit, and every revoke or access end takes that lock exclusive
// first. So a revoke or an access end sent while a submit waits on the client row queues behind
// the submit: the submission is kept, and the person's next submit is refused. A revoke that
// holds the access lock when a submit arrives (it waits on the grant row a fixture holds) makes
// the submit wait there, and once it commits the submit is refused at its door with nothing
// written. A grant that lapses while a submit
// waits on the client row is caught when the envelope asks again at commit: the submission,
// its operation and its applied event all roll back. Every step is ordered by what the database
// reports, never by a sleep. Every name and answer is made up.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CommandResult } from '../../packages/core-commands/src/commands/register-store.ts';
import { saveVoiceAnswer } from '../../packages/core-records/src/voice/answers-store.ts';
import { VOICE_V5 } from '../../packages/core-records/src/voice/index.ts';
import {
  createFreshDatabase,
  databaseUrlFromEnvironment,
  type FreshDatabase,
} from '../support/fresh-database.ts';
import { hold, waitingOn } from '../support/lock-waits.ts';
import { insertBusiness } from '../identity/fixture.ts';
import { enrol, grantTo, installSpine, WHOLE_BUSINESS, type Member } from '../commands/fixture.ts';
import {
  codeOf,
  holdClient,
  sendOwn,
  submitBody,
  submitterFor,
} from './brand-voice-submit-racers.ts';

const serverUrl = databaseUrlFromEnvironment();

if (serverUrl === undefined) {
  console.warn('brand voice submit revoke race: DATABASE_URL is unset, so nothing below ran.');
}

const READY_AT = Math.ceil((VOICE_V5.questions.length * 80) / 100);
const CODES = VOICE_V5.questions.slice(0, READY_AT).map((question) => question.code);

describe.skipIf(serverUrl === undefined)(
  'a brand voice submit racing a revoke or an access end',
  () => {
    let db: FreshDatabase;
    let businessId: string;
    let ada: Member;

    beforeAll(async () => {
      db = await createFreshDatabase({ part: 'bsr' });
      businessId = await insertBusiness(db.app, 'submit-revoke-race');
      await installSpine(db.app, businessId);
      ada = await enrol(db.app, businessId, 'Ada Lane');
      await db.app.withBusiness(businessId, async (tx) => {
        await grantTo(tx, ada, 'manage', WHOLE_BUSINESS, false, 'access');
      });
    }, 90_000);
    afterAll(async () => {
      await db?.drop();
    });

    const send = async (who: Member, body: Readonly<Record<string, unknown>>) =>
      await sendOwn(db.appUrl, businessId, who, body);

    /**
     * A client with the answers a submit needs, and a member who may submit for that client
     * alone; answers the client, the member and the member's grant.
     */
    const readyClient = async (): Promise<{
      readonly clientId: string;
      readonly cara: Member;
      readonly grantId: string;
    }> => {
      const clientId = await db.app.withBusiness(businessId, async (tx) => {
        const [row] = await tx.query<{ readonly id: string }>(
          `insert into public.clients (business_id, id, name, created_by_actor_id)
         values ($1, gen_random_uuid(), $2, $3) returning id::text as id`,
          [businessId, `Revoke Race ${randomUUID().slice(0, 6)}`, ada.actorId],
        );
        const id = String(row?.id);
        for (const code of CODES) {
          // oxlint-disable-next-line no-await-in-loop -- one answer after another
          const saved = await saveVoiceAnswer(tx, {
            clientId: id,
            version: VOICE_V5.version,
            questionCode: code,
            value: { main: '', followup: '', note: `Before ${code}` },
            actorId: ada.actorId,
            operationId: randomUUID(),
          });
          if (!saved.ok) throw new Error(`fill ${code}: ${saved.refusal.code}`);
        }
        return id;
      });
      const { member: cara, grantId } = await submitterFor(db.app, businessId, clientId);
      return { clientId, cara, grantId };
    };

    /** What one operation left: its submissions, register rows and applied audit events. */
    const kept = async (operationId: string): Promise<unknown> => {
      const [row] = await db.admin.execute(
        `select (select count(*)::int from public.questionnaire_submissions
                where business_id = $1 and operation_id = $2) as submissions,
              (select count(*)::int from public.operations
                where business_id = $1 and operation_id = $2 and outcome = 'applied') as operations,
              (select count(*)::int from public.audit_events
                where business_id = $1 and operation_id = $2 and outcome = 'applied') as applied`,
        [businessId, operationId],
      );
      return row;
    };

    const submissionsOf = async (clientId: string): Promise<number> => {
      const [row] = await db.admin.execute<{ readonly n: number }>(
        'select count(*)::int as n from public.questionnaire_submissions where client_id = $1',
        [clientId],
      );
      return row?.n ?? -1;
    };

    /**
     * `end` sent while `cara`'s submit waits on the held client row: it must queue on the access
     * lock behind the submit. Answers the submit's and the ending's results.
     */
    const endingBehindSubmit = async (
      clientId: string,
      cara: Member,
      end: Readonly<Record<string, unknown>>,
    ): Promise<{
      readonly submitted: string;
      readonly ended: string;
      readonly operationId: string;
    }> => {
      const body = submitBody(clientId);
      const holder = await holdClient(db.appUrl, businessId, clientId);
      let submitting: Promise<CommandResult> | undefined;
      let ending: Promise<CommandResult> | undefined;
      try {
        submitting = send(cara, body);
        await waitingOn(db.admin, 'transactionid', 'public.clients');
        ending = send(ada, end);
        // The ending asks for the access lock exclusive; the waiting submit holds it shared.
        await waitingOn(db.admin, 'advisory', 'pg_advisory_xact_lock(');
      } finally {
        await holder.letGo();
      }
      const [submitted, ended] = await Promise.all([submitting, ending]);
      if (submitted === undefined || ended === undefined) throw new Error('a racer never ran');
      return { submitted: codeOf(submitted), ended: codeOf(ended), operationId: body.operationId };
    };

    it('a revoke sent while a submit waits on the client row waits for the submit, which keeps its submission; the next submit is refused', async () => {
      const { clientId, cara, grantId } = await readyClient();
      const raced = await endingBehindSubmit(clientId, cara, {
        command: 'access.revoke',
        operationId: randomUUID(),
        grantId,
      });
      expect({ submitted: raced.submitted, ended: raced.ended }).toEqual({
        submitted: 'applied',
        ended: 'applied',
      });
      expect(await kept(raced.operationId)).toStrictEqual({
        submissions: 1,
        operations: 1,
        applied: 1,
      });
      expect(codeOf(await send(cara, submitBody(clientId)))).toBe('SCOPE_NOT_GRANTED');
      expect(await submissionsOf(clientId)).toBe(1);
    });

    it('an access end sent while a submit waits on the client row waits for the submit, which keeps its submission; the next submit is refused as ended', async () => {
      const { clientId, cara } = await readyClient();
      const raced = await endingBehindSubmit(clientId, cara, {
        command: 'access.end',
        operationId: randomUUID(),
        holderId: cara.personId,
      });
      expect({ submitted: raced.submitted, ended: raced.ended }).toEqual({
        submitted: 'applied',
        ended: 'applied',
      });
      expect(await kept(raced.operationId)).toStrictEqual({
        submissions: 1,
        operations: 1,
        applied: 1,
      });
      expect(codeOf(await send(cara, submitBody(clientId)))).toBe('AUTH_ACCESS_ENDED');
      expect(await submissionsOf(clientId)).toBe(1);
    });

    it('a revoke holding the access lock makes a submit wait at its door, and once it commits the submit is refused with nothing written', async () => {
      const { clientId, cara, grantId } = await readyClient();
      const body = submitBody(clientId);
      const grantRow = await hold(db.appUrl, businessId, async (tx) => {
        await tx.query('select 1 from public.grants where id = $1 for update', [grantId]);
      });
      let revoking: Promise<CommandResult> | undefined;
      let submitting: Promise<CommandResult> | undefined;
      try {
        revoking = send(ada, { command: 'access.revoke', operationId: randomUUID(), grantId });
        // The revoke takes the access lock exclusive, then waits on the held grant row.
        await waitingOn(db.admin, 'transactionid', 'from public.grants where business_id = $1');
        submitting = send(cara, body);
        await waitingOn(db.admin, 'advisory', 'pg_advisory_xact_lock_shared(');
      } finally {
        await grantRow.letGo();
      }
      const [revoked, submitted] = await Promise.all([revoking, submitting]);
      if (revoked === undefined || submitted === undefined) throw new Error('a racer never ran');
      expect(codeOf(revoked)).toBe('applied');
      expect(codeOf(submitted)).toBe('SCOPE_NOT_GRANTED');
      expect(await kept(body.operationId)).toStrictEqual({
        submissions: 0,
        operations: 0,
        applied: 0,
      });
    });

    it('a grant that lapses while a submit waits on the client row is caught at commit: the submission, its operation and its applied event roll back', async () => {
      const { clientId, cara, grantId } = await readyClient();
      const body = submitBody(clientId);
      const holder = await holdClient(db.appUrl, businessId, clientId);
      let submitting: Promise<CommandResult> | undefined;
      try {
        submitting = send(cara, body);
        await waitingOn(db.admin, 'transactionid', 'public.clients');
        // The grant's end falls after the submit's door and before its commit.
        await db.admin.execute(
          'update public.grants set expires_at = greatest(clock_timestamp(), granted_at) where id = $1',
          [grantId],
        );
      } finally {
        await holder.letGo();
      }
      const submitted = await submitting;
      if (submitted === undefined) throw new Error('the submit never ran');
      expect(codeOf(submitted)).toBe('SCOPE_NOT_GRANTED');
      expect(await kept(body.operationId)).toStrictEqual({
        submissions: 0,
        operations: 0,
        applied: 0,
      });
      expect(await submissionsOf(clientId)).toBe(0);
    });
  },
);
