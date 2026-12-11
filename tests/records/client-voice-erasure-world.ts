// SPDX-License-Identifier: AGPL-3.0-only
//
// What the client-record erasure proofs add to the brand voice and website worlds: a client
// whose own client person answered, changed three answers and submitted (and, for a website
// client, met the website form, changed its phone answer twice and submitted that form too);
// the runbook's Erasure step 2 for a client record, on the application's connection; and the
// reads that say what of a client's answers is left, what holds a planted marker, and a digest
// of every other row an erasure must leave alone. Every name and answer is made up.

import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import {
  connect,
  type BusinessId,
  type TenantQuery,
} from '../../packages/core-records/src/tenancy/database.ts';
import { harness, outcome } from '../authority/c32-clients-world.ts';
import { freshClient } from './client-record-world.ts';
import { clientPerson, said } from './brand-voice-world.ts';
import { READY_AT, fill, submit } from './brand-voice-submit-world.ts';
import { PHONE, meetRequired, webAnswer, webSubmit } from './website-onboarding-world.ts';

export type Key = 'alpha' | 'bravo';

const businessOf = (key: Key): string =>
  key === 'alpha' ? harness.world.alpha : harness.world.bravo;

export interface VoiceClient {
  readonly key: Key;
  readonly clientId: string;
  readonly actorId: string;
  readonly token: string;
  readonly marker: string;
}

/**
 * A fresh client whose own client person answers the questions a submit needs, changes three
 * of those answers (so the history holds an old and a new value), and submits once.
 */
export async function voiceClient(name: string, key: Key = 'alpha'): Promise<VoiceClient> {
  const token = key === 'alpha' ? harness.world.ada.token : harness.world.bea.token;
  const { id } = await freshClient(name, token, key);
  const person = await clientPerson(id, ['read', 'write'], key);
  const marker = `CANARY-erase-${randomUUID().slice(0, 8)}`;
  await fill(id, READY_AT, person.actorId, marker, key);
  await fill(id, 3, person.actorId, `${marker} changed`, key);
  const submitted = await submit(id, { token: person.token, key });
  expect(outcome(submitted), `${name}'s submit`).toEqual({ status: 200, code: 'ok' });
  return { key, clientId: id, actorId: person.actorId, token: person.token, marker };
}

/**
 * A brand voice client whose own client person also meets every required website question,
 * answers the phone question twice more with the marker (so the website record holds its
 * history), and submits the website form.
 */
export async function websiteClient(name: string, key: Key = 'alpha'): Promise<VoiceClient> {
  const client = await voiceClient(name, key);
  const caller = { token: client.token, key };
  await meetRequired(client.clientId, caller);
  for (const phone of [
    `${client.marker} phone, first change`,
    `${client.marker} phone, second change`,
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one change after another, as a client types
    const saved = await webAnswer(client.clientId, PHONE, said(phone), caller);
    expect(outcome(saved), `${name}'s phone`).toEqual({ status: 200, code: 'ok' });
  }
  expect(outcome(await webSubmit(client.clientId, caller)), `${name}'s website submit`).toEqual({
    status: 200,
    code: 'ok',
  });
  return client;
}

/** The brand voice records a client record links to, by id. */
export async function voiceRecordIds(clientId: string): Promise<readonly string[]> {
  const rows = await harness.world.db.admin.execute<{ readonly id: string }>(
    `select to_record_id::text as id from public.record_links
      where link_type = 'brand_voice' and from_record_id = $1 order by 1`,
    [clientId],
  );
  return rows.map((row) => row.id);
}

/** Every answer record a client record links to (brand voice and website onboarding), by id. */
export async function answerRecordIds(clientId: string): Promise<readonly string[]> {
  const rows = await harness.world.db.admin.execute<{ readonly id: string }>(
    `select to_record_id::text as id from public.record_links
      where link_type in ('brand_voice', 'website_onboarding') and from_record_id = $1
      order by 1`,
    [clientId],
  );
  return rows.map((row) => row.id);
}

/**
 * Erasure step 2 for a client record, as the runbook gives it, in one transaction: lock the
 * client, then the client record; read whether it holds or held a Xero contact; erase each brand
 * voice and website record it links to as a record (lock, unique values, its links through
 * `delete_record_links`, the record); then, unless it is Xero-held and kept, the client record's
 * unique values, links and row.
 */
export async function eraseIn(
  tx: TenantQuery,
  businessId: string,
  clientId: string,
): Promise<void> {
  await tx.query('select 1 from public.clients where business_id = $1 and id = $2 for update', [
    businessId,
    clientId,
  ]);
  await tx.query('select 1 from public.records where business_id = $1 and id = $2 for update', [
    businessId,
    clientId,
  ]);
  const [xero] = await tx.query<{ readonly held: boolean }>(
    `select exists (select 1 from public.record_external_ids
                     where business_id = $1 and record_id = $2)
         or exists (select 1 from public.record_external_id_changes
                     where business_id = $1 and record_id = $2) as held`,
    [businessId, clientId],
  );
  const voice = await tx.query<{ readonly id: string }>(
    `select to_record_id::text as id from public.live_record_links
      where business_id = $1 and from_record_id = $2
        and link_type in ('brand_voice', 'website_onboarding')`,
    [businessId, clientId],
  );
  const clientRecord = xero?.held === true ? [] : [clientId];
  for (const recordId of [...voice.map((row) => row.id), ...clientRecord]) {
    for (const [step, values] of [
      [
        'select 1 from public.records where business_id = $1 and id = $2 for update',
        [businessId, recordId],
      ],
      [
        'delete from public.record_unique_values where business_id = $1 and record_id = $2',
        [businessId, recordId],
      ],
      ['select public.delete_record_links(array[$1::uuid])', [recordId]],
      ['delete from public.records where business_id = $1 and id = $2', [businessId, recordId]],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- the runbook's steps, one after another
      await tx.query(step, [...values]);
    }
  }
}

/** The erasure on a connection of its own, closed after. */
export async function erase(client: VoiceClient): Promise<void> {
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
export async function everythingBut(
  clientId: string,
  recordIds: readonly string[],
): Promise<string> {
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
export async function leftOf(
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
export async function markerHits(marker: string): Promise<Record<string, number>> {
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
export async function failure(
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
