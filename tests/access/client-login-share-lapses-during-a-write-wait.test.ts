// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: a client login's read share that lapses while its submit waits on the client row is refused at the envelope's last ask of standing, judged at that statement's time, and the submit keeps no submission, operation or applied event; a share that outlasts the commit lets the same schedule apply
//
// A client login stands on its read share: no membership, one party-scoped
// questionnaire read share and the write grant beside it. Its submit is
// admitted at the door while the share is live, then waits on the client row
// a fixture holds. While it waits, the read share lapses. Let go, the submit
// reaches the envelope's last ask of the caller's standing, which must judge
// the share's lifetime at that statement, not at the transaction's start: the
// submit is refused there, and its submission, operation and applied event
// all roll back. A share whose lifetime outlasts the commit lets the same
// schedule apply. Every step is ordered by what the database reports, never
// by a sleep. Every name and answer is made up.

import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { executeCommand } from '../../packages/core-commands/src/commands/envelope.ts';
import type { CommandResult } from '../../packages/core-commands/src/commands/register-store.ts';
import { connect } from '../../packages/core-records/src/tenancy/database.ts';
import { saveVoiceAnswer } from '../../packages/core-records/src/voice/answers-store.ts';
import { VOICE_V5 } from '../../packages/core-records/src/voice/index.ts';
import type { Member } from '../commands/fixture.ts';
import { hold, waitingOn } from '../support/lock-waits.ts';
import {
  codeOf,
  enrol,
  grantsOf,
  invitedLogin,
  noDatabase,
  placed,
  signedIn,
  useClientLoginWorld,
  w,
  type Placed,
} from './c39-c-world.ts';

useClientLoginWorld();

const READY_AT = Math.ceil((VOICE_V5.questions.length * 80) / 100);

/** A seated client login of a placed client, with the answers a submit needs, and its read share. */
async function readyLogin(): Promise<{
  readonly at: Placed;
  readonly login: Member;
  readonly readShare: string;
}> {
  const at = await placed();
  const { invitationId, token } = await invitedLogin(at);
  expect((await enrol(token)).status, 'enrolled').toBe(200);
  expect(await grantsOf(at.personId)).toStrictEqual([
    `questionnaire:read@party:${at.clientId}`,
    `questionnaire:write@party:${at.clientId}`,
  ]);
  const login = await signedIn(invitationId, at.business);
  await w.db.app.withBusiness(at.business, async (tx) => {
    for (const question of VOICE_V5.questions.slice(0, READY_AT)) {
      // oxlint-disable-next-line no-await-in-loop -- one answer after another, one transaction
      const saved = await saveVoiceAnswer(tx, {
        clientId: at.clientId,
        version: VOICE_V5.version,
        questionCode: question.code,
        value: { main: '', followup: '', note: 'made-up note' },
        actorId: login.actorId,
        operationId: randomUUID(),
      });
      if (!saved.ok) throw new Error(`fill ${question.code}: ${saved.refusal.code}`);
    }
  });
  const [share] = await w.db.admin.execute<{ readonly id: string }>(
    `select id::text as id from public.grants
      where business_id = $1 and subject_kind = 'person' and subject_id = $2
        and scope_kind = 'party' and collection = 'questionnaire' and action = 'read'
        and revoked_at is null`,
    [at.business, at.personId],
  );
  if (share === undefined) throw new Error('the login holds no read share');
  return { at, login, readShare: share.id };
}

/** `questionnaire.submit` as the login, on a connection of its own, closed after. */
async function submitOwn(at: Placed, login: Member, operationId: string): Promise<CommandResult> {
  const connection = connect(w.db.appUrl, { source: 'racer' });
  try {
    return await executeCommand(connection, at.business as never, login.presented, 'api', {
      command: 'questionnaire.submit',
      operationId,
      clientId: at.clientId,
    } as never);
  } finally {
    await connection.close();
  }
}

/** What one operation left: its submissions, register rows and applied audit events. */
async function kept(at: Placed, operationId: string): Promise<unknown> {
  const [row] = await w.db.admin.execute(
    `select (select count(*)::int from public.questionnaire_submissions
              where business_id = $1 and operation_id = $2) as submissions,
            (select count(*)::int from public.operations
              where business_id = $1 and operation_id = $2 and outcome = 'applied') as operations,
            (select count(*)::int from public.audit_events
              where business_id = $1 and operation_id = $2 and outcome = 'applied') as applied`,
    [at.business, operationId],
  );
  return row;
}

/**
 * The login's submit sent while a fixture holds the client row, seen waiting
 * there, then `meanwhile` run on the owner connection before the row is let go.
 */
async function submitBehindTheClientRow(
  at: Placed,
  login: Member,
  operationId: string,
  meanwhile: () => Promise<void>,
): Promise<string> {
  const holder = await hold(w.db.appUrl, at.business, async (tx) => {
    await tx.query('select 1 from public.clients where id = $1 for update', [at.clientId]);
  });
  let submitting: Promise<CommandResult> | undefined;
  try {
    submitting = submitOwn(at, login, operationId);
    await waitingOn(w.db.admin, 'transactionid', 'public.clients');
    await meanwhile();
  } finally {
    await holder.letGo();
  }
  if (submitting === undefined) throw new Error('the submit never ran');
  return codeOf(await submitting);
}

describe.skipIf(noDatabase)("a client login's read share lapsing while its write waits", () => {
  it('a share that lapses after the door, while the submit waits on the client row, is refused at commit and the submit keeps nothing', async () => {
    const { at, login, readShare } = await readyLogin();
    const operationId = randomUUID();
    const code = await submitBehindTheClientRow(at, login, operationId, async () => {
      // The share's end falls after the submit's transaction began and before its last ask.
      const [lapsed] = await w.db.admin.execute<{ readonly id: string }>(
        `update public.grants set expires_at = greatest(clock_timestamp(), granted_at)
          where business_id = $1 and id = $2 returning id::text as id`,
        [at.business, readShare],
      );
      expect(lapsed?.id, 'the read share lapsed').toBe(readShare);
    });
    expect(code, 'the submit is refused at its last ask of standing').toBe('AUTH_NO_MEMBERSHIP');
    expect(await kept(at, operationId)).toStrictEqual({
      submissions: 0,
      operations: 0,
      applied: 0,
    });
  });

  it('a share whose lifetime outlasts the commit lets the same submit apply', async () => {
    const { at, login, readShare } = await readyLogin();
    const operationId = randomUUID();
    const code = await submitBehindTheClientRow(at, login, operationId, async () => {
      await w.db.admin.execute(
        `update public.grants set expires_at = clock_timestamp() + interval '1 hour'
          where business_id = $1 and id = $2`,
        [at.business, readShare],
      );
    });
    expect(code).toBe('applied');
    expect(await kept(at, operationId)).toStrictEqual({
      submissions: 1,
      operations: 1,
      applied: 1,
    });
  });
});
