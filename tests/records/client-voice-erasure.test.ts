// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: Privacy erasure of a client record takes its brand voice answers: the runbook's erasure, run as written on the application connection, removes the client's brand voice records, their answer history and its questionnaire submissions, and leaves every other client's, person's and business's rows whole; once the client record is gone the database refuses a submission for it; a submit and an erasure racing on the client lock leave no snapshot behind; the application still never changes or deletes a submission.
/* eslint-disable max-lines-per-function -- one suite on one world, its cases in order */
//
// The privacy runbook's erasure of a client record (`docs/local/PRIVACY-RUNBOOK.md`, Erasure
// step 2), run as written on the application's connection, takes the client's brand voice and
// website onboarding answers with it: each answer record the client record links to, with its
// answer history (`record_field_changes`), and every questionnaire submission of the client
// (either form), each a snapshot of the answers. Nothing of another client in the same business, of another person's
// answers or of another business changes. The application still only adds and reads a
// submission, and once the client record is gone the database refuses a submission for it. A
// submit holding the client's lock makes the erasure wait, and its snapshot goes with the
// erasure; an erasure holding the lock makes a submit wait, and the submit is then refused.
// Every name and answer is made up.

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { connect, type BusinessId } from '../../packages/core-records/src/tenancy/database.ts';
import { submitVoiceQuestionnaire } from '../../packages/core-records/src/voice/submissions-store.ts';
import { serverUrl } from '../acceptance/world.ts';
import { harness, useClientsWorld } from '../authority/c32-clients-world.ts';
import { hold, waitingOn } from '../support/lock-waits.ts';
import { voiceCounts } from './brand-voice-world.ts';
import { READY_AT, submissionCount } from './brand-voice-submit-world.ts';
import {
  erase,
  eraseIn,
  answerRecordIds,
  everythingBut,
  failure,
  leftOf,
  markerHits,
  voiceClient,
  voiceRecordIds,
  websiteClient,
} from './client-voice-erasure-world.ts';
import { WEBSITE, formSubmissions, websiteCounts } from './website-onboarding-world.ts';

useClientsWorld();

const RUNBOOK = readFileSync(
  new URL('../../docs/local/PRIVACY-RUNBOOK.md', import.meta.url),
  'utf8',
);

describe("the privacy runbook names a client record's brand voice and website answers", () => {
  it('Erasure step 2 erases the brand voice and website records a client record links to and says its submissions go with it', () => {
    const erasure = RUNBOOK.slice(RUNBOOK.indexOf('### Erasure'), RUNBOOK.indexOf('### Export'));
    expect(erasure).toContain('select 1 from clients where business_id');
    expect(erasure).toContain('`brand_voice`');
    expect(erasure).toContain('`website_onboarding`');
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

    it("the runbook erasure takes the client's website onboarding record, its answer history and its website submission, and nothing of another client's or business's website answers", async () => {
      const erased = await websiteClient('Erase Website Clinic');
      const kept = await websiteClient('Kept Website Clinic');
      const bravos = await websiteClient('Bravo Kept Website Clinic', 'bravo');
      const records = await answerRecordIds(erased.clientId);
      expect(records).toHaveLength(2);
      expect(await leftOf(erased.clientId, records)).toMatchObject({
        records: 3,
        submissions: 2,
        links: 2,
      });
      expect(await markerHits(erased.marker)).toMatchObject({ records: 2, submissions: 2 });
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
        expect(await websiteCounts(other.clientId), other.marker).toEqual({ records: 1, links: 1 });
        // oxlint-disable-next-line no-await-in-loop -- one client after another
        expect(await formSubmissions(other.clientId, WEBSITE), other.marker).toBe(1);
        // oxlint-disable-next-line no-await-in-loop -- one client after another
        expect(await markerHits(other.marker), other.marker).toMatchObject({
          records: 2,
          submissions: 2,
        });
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
      const [key] = await harness.world.db.admin.execute<{ readonly validated: boolean }>(
        `select convalidated as validated from pg_constraint
          where conname = 'questionnaire_submissions_client_record_fkey'`,
      );
      expect(key, 'validated where no submission outlived its client record').toEqual({
        validated: true,
      });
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
