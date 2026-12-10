// SPDX-License-Identifier: AGPL-3.0-only
/* eslint-disable max-lines-per-function -- one suite on one world, its cases in order */
//
// The privacy runbook's erasure of a client record (`docs/local/PRIVACY-RUNBOOK.md`, Erasure
// step 2), run as written on the application's connection, takes the client's brand voice
// answers with it: each brand voice record the client record links to, with its answer
// history (`record_field_changes`), and every questionnaire submission of the client, each a
// snapshot of the answers. Nothing of another client in the same business, of another person's
// answers or of another business changes. The application still only adds and reads a
// submission, and once the client record is gone the database refuses a submission for it. A
// submit holding the client's lock makes the erasure wait, and its snapshot goes with the
// erasure; an erasure holding the lock makes a submit wait, and the submit is then refused.
// Every name and answer is made up.

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  connect,
  type BusinessId,
  type TenantQuery,
} from '../../packages/core-records/src/tenancy/database.ts';
import { submitVoiceQuestionnaire } from '../../packages/core-records/src/voice/submissions-store.ts';
import { serverUrl } from '../acceptance/world.ts';
import { harness, outcome, useClientsWorld } from '../authority/c32-clients-world.ts';
import { hold, waitingOn } from '../support/lock-waits.ts';
import { freshClient } from './client-record-world.ts';
import { clientPerson, voiceCounts } from './brand-voice-world.ts';
import { READY_AT, fill, submissionCount, submit } from './brand-voice-submit-world.ts';

useClientsWorld();

type Key = 'alpha' | 'bravo';

const RUNBOOK = readFileSync(
  new URL('../../docs/local/PRIVACY-RUNBOOK.md', import.meta.url),
  'utf8',
);

const businessOf = (key: Key): string =>
  key === 'alpha' ? harness.world.alpha : harness.world.bravo;

interface VoiceClient {
  readonly key: Key;
  readonly clientId: string;
  readonly actorId: string;
  readonly marker: string;
}

/**
 * A fresh client whose own client person answers the questions a submit needs, changes three
 * of those answers (so the history holds an old and a new value), and submits once.
 */
async function voiceClient(name: string, key: Key = 'alpha'): Promise<VoiceClient> {
  const token = key === 'alpha' ? harness.world.ada.token : harness.world.bea.token;
  const { id } = await freshClient(name, token, key);
  const person = await clientPerson(id, ['read', 'write'], key);
  const marker = `CANARY-erase-${randomUUID().slice(0, 8)}`;
  await fill(id, READY_AT, person.actorId, marker, key);
  await fill(id, 3, person.actorId, `${marker} changed`, key);
  const submitted = await submit(id, { token: person.token, key });
  expect(outcome(submitted), `${name}'s submit`).toEqual({ status: 200, code: 'ok' });
  return { key, clientId: id, actorId: person.actorId, marker };
}

/** The brand voice records a client record links to, by id. */
async function voiceRecordIds(clientId: string): Promise<readonly string[]> {
  const rows = await harness.world.db.admin.execute<{ readonly id: string }>(
    `select to_record_id::text as id from public.record_links
      where link_type = 'brand_voice' and from_record_id = $1 order by 1`,
    [clientId],
  );
  return rows.map((row) => row.id);
}

/**
 * Erasure step 2 for a client record, as the runbook gives it, in one transaction: lock the
 * client, then the client record; erase each brand voice record it links to as a record (lock,
 * unique values, links, the record); then the client record's unique values, links and row.
 */
async function eraseIn(tx: TenantQuery, businessId: string, clientId: string): Promise<void> {
  await tx.query('select 1 from public.clients where business_id = $1 and id = $2 for update', [
    businessId,
    clientId,
  ]);
  await tx.query('select 1 from public.records where business_id = $1 and id = $2 for update', [
    businessId,
    clientId,
  ]);
  const voice = await tx.query<{ readonly id: string }>(
    `select to_record_id::text as id from public.record_links
      where business_id = $1 and from_record_id = $2 and link_type = 'brand_voice'`,
    [businessId, clientId],
  );
  for (const recordId of [...voice.map((row) => row.id), clientId]) {
    for (const step of [
      'select 1 from public.records where business_id = $1 and id = $2 for update',
      'delete from public.record_unique_values where business_id = $1 and record_id = $2',
      `delete from public.record_links
        where business_id = $1 and (from_record_id = $2 or to_record_id = $2)`,
      'delete from public.records where business_id = $1 and id = $2',
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- the runbook's steps, one after another
      await tx.query(step, [businessId, recordId]);
    }
  }
}

/** The erasure on a connection of its own, closed after. */
async function erase(client: VoiceClient): Promise<void> {
  const connection = connect(harness.world.db.appUrl, { source: 'erasure' });
  try {
    await connection.withBusiness(businessOf(client.key) as BusinessId, async (tx) => {
      await eraseIn(tx, businessOf(client.key), client.clientId);
    });
  } finally {
    await connection.close();
  }
}

/**
 * Every stored row an erasure of `erased` must leave alone, as one digest: the records, field
 * changes and submissions of every business, the erased client's own taken out.
 */
async function everythingBut(clientId: string, recordIds: readonly string[]): Promise<string> {
  const gone = [clientId, ...recordIds];
  const [row] = await harness.world.db.admin.execute<{ readonly digest: string }>(
    `select md5(
       (select coalesce(string_agg(t::text, '|' order by t::text), '')
          from public.records t where t.id <> all($1::uuid[]))
       || '#' ||
       (select coalesce(string_agg(t::text, '|' order by t::text), '')
          from public.record_field_changes t where t.record_id <> all($1::uuid[]))
       || '#' ||
       (select coalesce(string_agg(t::text, '|' order by t::text), '')
          from public.questionnaire_submissions t where t.client_id <> $2::uuid)
     ) as digest`,
    [gone, clientId],
  );
  return String(row?.digest);
}

/** What the database still holds of a client's brand voice answers, counted. */
async function leftOf(
  clientId: string,
  recordIds: readonly string[],
): Promise<Record<string, number>> {
  const [row] = await harness.world.db.admin.execute<Record<string, number>>(
    `select (select count(*)::int from public.records where id = any($1::uuid[])) as records,
            (select count(*)::int from public.record_field_changes
              where record_id = any($1::uuid[])) as history,
            (select count(*)::int from public.questionnaire_submissions
              where client_id = $2::uuid) as submissions,
            (select count(*)::int from public.record_links
              where from_record_id = $2::uuid or to_record_id = any($1::uuid[])) as links`,
    [[clientId, ...recordIds], clientId],
  );
  return row ?? {};
}

/** Every stored row holding `marker` in its text, by table. */
async function markerHits(marker: string): Promise<Record<string, number>> {
  const [row] = await harness.world.db.admin.execute<Record<string, number>>(
    `select (select count(*)::int from public.records t
              where strpos(t.data::text, $1) > 0) as records,
            (select count(*)::int from public.record_field_changes t
              where strpos(t::text, $1) > 0) as history,
            (select count(*)::int from public.questionnaire_submissions t
              where strpos(t.answers::text, $1) > 0) as submissions`,
    [marker],
  );
  return row ?? {};
}

/** The error code and constraint a statement on the application's connection raises. */
async function failure(
  key: Key,
  statement: string,
  params: unknown[],
): Promise<Record<string, unknown>> {
  try {
    await harness.world.db.app.withBusiness(businessOf(key), async (tx) => {
      await tx.query(statement, params);
    });
  } catch (error) {
    const { code, constraint_name: constraint } = error as Record<string, unknown>;
    return { code, constraint };
  }
  return { code: 'none' };
}

describe("the privacy runbook names a client record's brand voice answers", () => {
  it('Erasure step 2 erases the brand voice records a client record links to and says its submissions go with it', () => {
    const erasure = RUNBOOK.slice(RUNBOOK.indexOf('### Erasure'), RUNBOOK.indexOf('### Export'));
    expect(erasure).toContain('select 1 from clients where business_id');
    expect(erasure).toContain('`brand_voice`');
    expect(erasure).toContain('`questionnaire_submissions`');
  });
});

describe.skipIf(serverUrl === undefined)(
  "a client record's erasure takes its brand voice answers",
  () => {
    it("the runbook erasure, run as written on the application connection, takes the client's brand voice records, their answer history and its submissions, and nothing of another client, person or business", async () => {
      const erased = await voiceClient('Erase Voice Clinic');
      const kept = await voiceClient('Kept Voice Clinic');
      const bravos = await voiceClient('Bravo Kept Voice Clinic', 'bravo');
      const records = await voiceRecordIds(erased.clientId);
      expect(records).toHaveLength(1);
      const held = await leftOf(erased.clientId, records);
      expect(held).toMatchObject({ records: 2, submissions: 1, links: 1 });
      expect(held['history']).toBeGreaterThanOrEqual(READY_AT + 3);
      const named = await markerHits(erased.marker);
      expect(named).toMatchObject({ records: 1, submissions: 1 });
      expect(named['history']).toBeGreaterThanOrEqual(READY_AT + 3);
      const before = await everythingBut(erased.clientId, records);

      await erase(erased);

      expect(await leftOf(erased.clientId, records)).toEqual({
        records: 0,
        history: 0,
        submissions: 0,
        links: 0,
      });
      expect(await markerHits(erased.marker)).toEqual({ records: 0, history: 0, submissions: 0 });
      expect(await everythingBut(erased.clientId, records)).toEqual(before);
      for (const other of [kept, bravos]) {
        // oxlint-disable-next-line no-await-in-loop -- one client after another
        expect(await submissionCount(other.clientId), other.marker).toBe(1);
        // oxlint-disable-next-line no-await-in-loop -- one client after another
        expect(await voiceCounts(other.clientId), other.marker).toEqual({ records: 1, links: 1 });
        // oxlint-disable-next-line no-await-in-loop -- one client after another
        const hits = await markerHits(other.marker);
        expect(hits, other.marker).toMatchObject({ records: 1, submissions: 1 });
        expect(hits['history'], other.marker).toBeGreaterThanOrEqual(READY_AT + 3);
      }
    });

    it('once the client record is erased, the database refuses a submission for that client', async () => {
      const erased = await voiceClient('Refused After Erase Clinic');
      await erase(erased);
      expect(
        await failure(
          'alpha',
          `insert into public.questionnaire_submissions
           (business_id, client_id, version, answers, record_revision, submitted_by_actor_id,
            operation_id)
         values ($1, $2, 'voice-2026-10-22-v5', '{}'::jsonb, 1, $3, $4)`,
          [harness.world.alpha, erased.clientId, erased.actorId, randomUUID()],
        ),
      ).toEqual({ code: '23503', constraint: 'questionnaire_submissions_client_record_fkey' });
      expect(await submissionCount(erased.clientId)).toBe(0);
    });

    it('a submit holding the client lock makes the erasure wait, and once it commits its snapshot goes with the erasure', async () => {
      const erased = await voiceClient('Held Submit Clinic');
      const holder = await hold(harness.world.db.appUrl, harness.world.alpha, async (tx) => {
        const submitted = await submitVoiceQuestionnaire(tx, {
          clientId: erased.clientId,
          actorId: erased.actorId,
          operationId: randomUUID(),
        });
        expect(submitted.ok).toBe(true);
      });
      try {
        const erasing = erase(erased);
        await waitingOn(harness.world.db.admin, 'transactionid', 'public.clients');
        await holder.letGo();
        await erasing;
      } finally {
        await holder.letGo().catch(() => null);
      }
      expect(await submissionCount(erased.clientId)).toBe(0);
      expect(await markerHits(erased.marker)).toEqual({ records: 0, history: 0, submissions: 0 });
    });

    it('an erasure holding the client lock makes a submit wait, and the submit is then refused and writes nothing', async () => {
      const erased = await voiceClient('Held Erasure Clinic');
      const holder = await hold(harness.world.db.appUrl, harness.world.alpha, async (tx) => {
        await eraseIn(tx, harness.world.alpha, erased.clientId);
      });
      let submitting: Promise<string> | undefined;
      const connection = connect(harness.world.db.appUrl, { source: 'racer' });
      try {
        submitting = connection.withBusiness(harness.world.alpha as BusinessId, async (tx) => {
          const submitted = await submitVoiceQuestionnaire(tx, {
            clientId: erased.clientId,
            actorId: erased.actorId,
            operationId: randomUUID(),
          });
          return submitted.ok ? 'ok' : submitted.refusal.code;
        });
        await waitingOn(harness.world.db.admin, 'transactionid', 'public.clients');
        await holder.letGo();
        // The submit's join partner may be the client record it read before the wait, so it is
        // refused as no client or as no answers; either way it writes nothing.
        expect(await submitting).toMatch(/^(NOT_FOUND|VOICE_NOT_READY)$/u);
      } finally {
        await holder.letGo().catch(() => null);
        await submitting?.catch(() => null);
        await connection.close();
      }
      expect(await submissionCount(erased.clientId)).toBe(0);
    });

    it('the application connection may add and read a submission, never change or delete one', async () => {
      const client = await voiceClient('Append Only Voice Clinic');
      for (const statement of [
        'delete from public.questionnaire_submissions where business_id = $1 and client_id = $2',
        `update public.questionnaire_submissions set answers = '{}'::jsonb
        where business_id = $1 and client_id = $2`,
      ]) {
        // oxlint-disable-next-line no-await-in-loop -- one statement after another
        expect(await failure('alpha', statement, [harness.world.alpha, client.clientId])).toEqual({
          code: '42501',
          constraint: undefined,
        });
      }
      expect(await submissionCount(client.clientId)).toBe(1);
      const [grants] = await harness.world.db.admin.execute<Record<string, boolean>>(
        `select has_table_privilege('ops_astro_app', 'public.questionnaire_submissions', 'select') as s,
              has_table_privilege('ops_astro_app', 'public.questionnaire_submissions', 'insert') as i,
              has_table_privilege('ops_astro_app', 'public.questionnaire_submissions', 'update') as u,
              has_table_privilege('ops_astro_app', 'public.questionnaire_submissions', 'delete') as d,
              has_table_privilege('ops_astro_app', 'public.questionnaire_submissions', 'truncate') as t`,
      );
      expect(grants).toEqual({ s: true, i: true, u: false, d: false, t: false });
    });
  },
);
