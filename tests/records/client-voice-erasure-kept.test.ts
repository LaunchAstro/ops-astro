// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: Privacy erasure of a client record kept for its Xero contact: the runbook still takes the client's brand voice and website records and their history on the application connection, keeps the client record and its Xero rows, and the runbook's owner-connection statement takes its submissions; nothing of another client or business changes, and the application still cannot delete a submission.
/* eslint-disable max-lines-per-function -- one suite on one world, its cases in order */
//
// The privacy runbook's erasure of a client record whose record must be kept: a client record
// that holds or once held a Xero contact is refused by the database and kept until the copy
// register's erasure fan-out. Its client's brand voice and website answers still go: the
// runbook erases each answer record it links to on the application's connection (each taking
// its answer history), keeps the client record and its Xero rows, and then removes the client's
// submissions with its one statement on the owner's connection. Nothing of another client or
// business changes, and the application still cannot run that statement. Every name and answer
// is made up.

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import { harness, outcome, useClientsWorld } from '../authority/c32-clients-world.ts';
import { submissionCount } from './brand-voice-submit-world.ts';
import {
  answerRecordIds,
  erase,
  everythingBut,
  failure,
  markerHits,
  websiteClient,
} from './client-voice-erasure-world.ts';
import {
  LEFT_OVER_SUBMISSIONS,
  OWNER_REMOVES_SUBMISSIONS,
  asOwner,
  inRunbook,
} from './owner-removes-submissions.ts';
import { WEBSITE, formSubmissions, websiteCounts } from './website-onboarding-world.ts';
import { contactId, setXero } from './xero-contact-id-world.ts';

useClientsWorld();

const RUNBOOK = readFileSync(
  new URL('../../docs/local/PRIVACY-RUNBOOK.md', import.meta.url),
  'utf8',
);

/** What is left of a client record, its answer records, their history and links, and its Xero rows. */
async function heldOf(
  clientId: string,
  answerIds: readonly string[],
): Promise<Record<string, number>> {
  const [row] = await harness.world.db.admin.execute<Record<string, number>>(
    `select (select count(*)::int from public.records where id = $1::uuid) as client_record,
            (select count(*)::int from public.records where id = any($2::uuid[])) as answers,
            (select count(*)::int from public.record_field_changes
              where record_id = any($2::uuid[])) as history,
            (select count(*)::int from public.record_links
              where from_record_id = any($2::uuid[]) or to_record_id = any($2::uuid[])) as links,
            (select count(*)::int from public.record_external_ids
              where record_id = $1::uuid) as xero,
            (select count(*)::int from public.record_external_id_changes
              where record_id = $1::uuid) as xero_changes`,
    [clientId, answerIds],
  );
  return row ?? {};
}

describe("the privacy runbook keeps a Xero-held client record but not its client's answers", () => {
  it("Erasure step 2 checks the client record for a Xero contact and names the owner's statements that list and remove submissions, checked against the step 1 export", () => {
    // One line however the page wraps it: a code span may break across lines.
    const erasure = RUNBOOK.slice(
      RUNBOOK.indexOf('### Erasure'),
      RUNBOOK.indexOf('### Export'),
    ).replaceAll(/\s+/gu, ' ');
    expect(erasure).toContain('whether it holds or held a Xero contact');
    expect(erasure).toContain("owner's connection");
    expect(erasure).toContain('`set local row_security = off`');
    expect(erasure).toContain(inRunbook(LEFT_OVER_SUBMISSIONS));
    expect(erasure).toContain(inRunbook(OWNER_REMOVES_SUBMISSIONS));
    expect(erasure).toContain('as many rows as the step 1 export holds');
    expect(erasure).toContain("the kept client's submissions count 0");
  });
});

describe.skipIf(serverUrl === undefined)(
  'the erasure of a client record kept for its Xero contact',
  () => {
    it("takes the client's brand voice and website records and their history on the application connection, keeps the client record and its Xero rows, and the owner statement takes its submissions; nothing of another client or business changes", async () => {
      const erased = await websiteClient('Xero Held Voice Clinic');
      expect(outcome(await setXero(erased.clientId, contactId()))).toEqual({
        status: 200,
        code: 'ok',
      });
      const kept = await websiteClient('Kept Beside Xero Clinic');
      const bravos = await websiteClient('Bravo Beside Xero Clinic', 'bravo');
      const answers = await answerRecordIds(erased.clientId);
      expect(answers).toHaveLength(2);
      const held = await heldOf(erased.clientId, answers);
      expect(held).toMatchObject({
        client_record: 1,
        answers: 2,
        links: 2,
        xero: 1,
        xero_changes: 1,
      });
      expect(await submissionCount(erased.clientId)).toBe(2);
      const before = await everythingBut(erased.clientId, answers);

      await erase(erased);
      expect(await submissionCount(erased.clientId), 'the erasure itself keeps them').toBe(2);
      const removed = await asOwner(harness.world.db.admin, OWNER_REMOVES_SUBMISSIONS, [
        harness.world.alpha,
        erased.clientId,
      ]);
      expect(removed).toHaveLength(2);

      expect(await heldOf(erased.clientId, answers)).toEqual({
        client_record: 1,
        answers: 0,
        history: 0,
        links: 0,
        xero: 1,
        xero_changes: 1,
      });
      expect(await submissionCount(erased.clientId)).toBe(0);
      expect(await markerHits(erased.marker)).toEqual({ records: 0, history: 0, submissions: 0 });
      expect(await everythingBut(erased.clientId, answers)).toEqual(before);
      for (const other of [kept, bravos]) {
        // oxlint-disable-next-line no-await-in-loop -- one client after another
        expect(await websiteCounts(other.clientId), other.marker).toEqual({ records: 1, links: 1 });
        // oxlint-disable-next-line no-await-in-loop -- one client after another
        expect(await formSubmissions(other.clientId, WEBSITE), other.marker).toBe(1);
        // oxlint-disable-next-line no-await-in-loop -- one client after another
        expect(await submissionCount(other.clientId), other.marker).toBe(2);
      }
    });

    it("the application cannot run the owner statement: a client's submissions stay", async () => {
      const client = await websiteClient('Owner Statement Refused Clinic');
      expect(
        await failure('alpha', OWNER_REMOVES_SUBMISSIONS, [harness.world.alpha, client.clientId]),
      ).toMatchObject({ code: '42501' });
      expect(await submissionCount(client.clientId)).toBe(2);
    });
  },
);
