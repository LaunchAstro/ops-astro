// SPDX-License-Identifier: AGPL-3.0-only
//
// The migration that ties each brand voice submission to its client's record, on an
// installation where an erasure made under the earlier runbook took a client record and left
// that client's submission. The migration completes and deletes nothing: the left submission
// stays, the new key stays unvalidated, and the key still refuses a new submission for the
// erased client and still takes a client's submissions with its record; the runbook's owner
// statement then removes the left submission. Every name is made up.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  applyMigrations,
  readMigrations,
} from '../../packages/core-records/src/tenancy/migrate.ts';
import {
  createEmptyDatabase,
  databaseUrlFromEnvironment,
  type EmptyDatabase,
} from '../support/fresh-database.ts';
import { insertActor, insertBusiness, insertPerson } from '../identity/fixture.ts';
import { OWNER_REMOVES_SUBMISSIONS } from './owner-removes-submissions.ts';

const ALL = readMigrations('migrations');
const SUBMISSIONS_KEY = '20261210050341';
const BEFORE = ALL.filter((m) => m.version < SUBMISSIONS_KEY);
const MIGRATION = ALL.filter((m) => m.version.startsWith(SUBMISSIONS_KEY));

let db: EmptyDatabase;
let alpha: string;
let actor: string;

const addClient = async (name: string): Promise<string> =>
  await db.app.withBusiness(alpha, async (tx) => {
    const id = randomUUID();
    await tx.query(
      `insert into public.clients (business_id, id, name, created_by_actor_id)
       values ($1, $2, $3, $4)`,
      [alpha, id, name, actor],
    );
    return id;
  });

const SUBMIT = `insert into public.questionnaire_submissions
     (business_id, client_id, version, answers, record_revision, submitted_by_actor_id,
      operation_id)
   values ($1, $2, 'voice-2026-10-22-v5', '{}'::jsonb, 1, $3, $4)`;

const submitFor = async (clientId: string): Promise<void> => {
  await db.app.withBusiness(alpha, async (tx) => {
    await tx.query(SUBMIT, [alpha, clientId, actor, randomUUID()]);
  });
};

const submissionsOf = async (clientId: string): Promise<number> => {
  const [row] = await db.admin.execute<{ readonly n: number }>(
    'select count(*)::int as n from public.questionnaire_submissions where client_id = $1',
    [clientId],
  );
  return row?.n ?? -1;
};

/** Whether the submissions key to the client record is validated. */
const keyValidated = async (): Promise<boolean | undefined> => {
  const [key] = await db.admin.execute<{ readonly validated: boolean }>(
    `select convalidated as validated from pg_constraint
      where conname = 'questionnaire_submissions_client_record_fkey'`,
  );
  return key?.validated;
};

/** The code and constraint a submission for `clientId` is refused with, or `none`. */
const refusalOf = async (clientId: string): Promise<Record<string, unknown>> => {
  try {
    await submitFor(clientId);
    return { code: 'none' };
  } catch (error) {
    const { code, constraint_name: constraint } = error as Record<string, unknown>;
    return { code, constraint };
  }
};

const deleteRecord = async (recordId: string): Promise<void> => {
  await db.app.withBusiness(alpha, async (tx) => {
    await tx.query('delete from public.records where business_id = $1 and id = $2', [
      alpha,
      recordId,
    ]);
  });
};

describe.skipIf(databaseUrlFromEnvironment() === undefined)(
  'the submissions key migration where an earlier erasure left a submission',
  () => {
    beforeAll(async () => {
      db = await createEmptyDatabase({ part: 'subserase' });
      await applyMigrations(db.admin, BEFORE);
      alpha = await insertBusiness(db.app, 'alpha');
      actor = await db.app.withBusiness(alpha, async (tx) => {
        const person = await insertPerson(tx, 'Ada');
        return await insertActor(tx, person);
      });
    }, 300_000);

    afterAll(async () => {
      await db?.drop();
    });

    it("completes, deletes nothing, leaves the key unvalidated, and the key still refuses a new submission for the erased client and still cascades; the runbook's owner statement removes the left submission", async () => {
      const kept = await addClient('Kept Submitting Clinic');
      const erased = await addClient('Erased Before The Key Clinic');
      await submitFor(kept);
      await submitFor(erased);
      // The earlier runbook's client-record erasure: the record goes, its submission stays.
      await deleteRecord(erased);
      expect(await submissionsOf(erased)).toBe(1);

      await db.closeSessions();
      await applyMigrations(db.admin, MIGRATION);

      expect(await keyValidated()).toBe(false);
      expect(await submissionsOf(erased)).toBe(1);
      expect(await submissionsOf(kept)).toBe(1);
      expect(await refusalOf(erased)).toEqual({
        code: '23503',
        constraint: 'questionnaire_submissions_client_record_fkey',
      });

      await deleteRecord(kept);
      expect(await submissionsOf(kept)).toBe(0);
      expect(await submissionsOf(erased)).toBe(1);

      await db.admin.execute(OWNER_REMOVES_SUBMISSIONS, [alpha, erased]);
      expect(await submissionsOf(erased)).toBe(0);
    });
  },
);
