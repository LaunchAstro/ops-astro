// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: Client facts (#2642): every client has a client record sharing its id; record.get reads it in the preset layout and record.update changes fields as one tracked version, keeping each changed field's old and new value; replay, a stale revision, a bad ABN, email, website, amount or owner, and an unknown field each write nothing; a field the business adds reads and saves (RC-21).
/* eslint-disable max-lines-per-function -- one suite on one world, its cases in order */
//
// #2642 (spec #2641; roadmap#980 answers 1 and 4): a client's facts on its
// record. Every client has a `client` record sharing its id, made with it;
// `record.get` reads it in the type's layout and `record.update` changes some
// of its fields as one version, the tracked action, keeping each changed
// field's old and new value. Each case below is one acceptance line of the
// ticket. The world is `client-record-world.ts`'s; every name is made up.

import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { CLIENT_FIELDS } from '../../packages/core-records/src/clients/client-fields.ts';
import { serverUrl } from '../acceptance/world.ts';
import { as, detailOf, harness, outcome, useClientsWorld } from '../authority/c32-clients-world.ts';
import {
  BAD_ABN,
  changesOf,
  fieldOf,
  freshClient,
  GOOD_ABN,
  recordOf,
  stored,
  update,
} from './client-record-world.ts';

useClientsWorld();

describe.skipIf(serverUrl === undefined)('a client record: walk in and edit', () => {
  it('a client opens to its record in the preset layout, and an edit of ABN and billing email persists', async () => {
    const client = await freshClient('Walk-in Clinic');
    const before = await recordOf(client.id);
    expect(before.recordId).toBe(client.id);
    expect(before.archived).toBe(false);
    expect(before.fields.map((field) => field.key)).toEqual(CLIENT_FIELDS.map((f) => f.key));
    expect(before.fields.every((field) => field.value === null)).toBe(true);
    expect(fieldOf(before, 'abn')?.format).toBe('abn');

    const saved = await update(client.id, before.revision, {
      abn: GOOD_ABN,
      billing_email: 'accounts@example.com',
    });
    expect(outcome(saved)).toEqual({ status: 200, code: 'ok' });
    expect(detailOf(saved)['fields']).toEqual(['abn', 'billing_email']);

    const after = await recordOf(client.id);
    expect(after.revision).toBeGreaterThan(before.revision);
    expect(fieldOf(after, 'abn')?.value).toBe('12100000691');
    expect(fieldOf(after, 'billing_email')?.value).toBe('accounts@example.com');
    expect(fieldOf(after, 'website')?.value).toBeNull();
  });

  it('record.update is one tracked action, and each changed field keeps its old and new value, by whom', async () => {
    const client = await freshClient('Tracked Clinic');
    const operationId = randomUUID();
    const first = await update(
      client.id,
      client.revision,
      { billing_email: 'old@example.com', tier: 'Gold' },
      { operationId },
    );
    expect(outcome(first)).toEqual({ status: 200, code: 'ok' });
    const at = (await recordOf(client.id)).revision;
    const second = await update(client.id, at, { billing_email: 'new@example.com', tier: '' });
    expect(outcome(second)).toEqual({ status: 200, code: 'ok' });

    const ada = harness.world.ada.actorId;
    expect(await changesOf(client.id)).toEqual([
      {
        field_key: 'billing_email',
        old_value: null,
        new_value: 'old@example.com',
        revision: at,
        actor: ada,
      },
      { field_key: 'tier', old_value: null, new_value: 'Gold', revision: at, actor: ada },
      {
        field_key: 'billing_email',
        old_value: 'old@example.com',
        new_value: 'new@example.com',
        revision: at + 1,
        actor: ada,
      },
      { field_key: 'tier', old_value: 'Gold', new_value: null, revision: at + 1, actor: ada },
    ]);
    const events = await harness.world.db.admin.execute<{ outcome: string; actor: string }>(
      `select outcome, actor_id::text as actor from public.audit_events
        where business_id = $1 and command = 'record.update' and subject_record_id = $2
        order by seq`,
      [harness.world.alpha, client.id],
    );
    expect(events).toEqual([
      { outcome: 'applied', actor: ada },
      { outcome: 'applied', actor: ada },
    ]);
    // The audit keeps names, never a value (P20).
    const trail = JSON.stringify(
      await harness.world.db.admin.execute(
        `select a.* from public.audit_events a where a.subject_record_id = $1`,
        [client.id],
      ),
    );
    expect(trail).not.toContain('tracked.example');

    const history = fieldOf(await recordOf(client.id), 'billing_email')?.history ?? [];
    expect(history.map((change) => [change['from'], change['to'], change['byKind']])).toEqual([
      ['old@example.com', 'new@example.com', 'person'],
      [null, 'old@example.com', 'person'],
    ]);
    expect(typeof history[0]?.['by']).toBe('string');
    expect(fieldOf(await recordOf(client.id), 'tier')?.history).toBeUndefined();
  });

  it('each applied record.update joins the audit chain naming the fields it changed, never a value', async () => {
    const client = await freshClient('Audited Fields Clinic');
    const first = await update(client.id, client.revision, { billing_email: 'old@example.com' });
    expect(outcome(first)).toEqual({ status: 200, code: 'ok' });
    const at = Number(detailOf(first)['version']);
    const second = await update(client.id, at, { billing_email: 'new@example.com', tier: 'Gold' });
    expect(outcome(second)).toEqual({ status: 200, code: 'ok' });
    const events = await harness.world.db.admin.execute<{ changes: unknown }>(
      `select field_changes as changes from public.audit_events
        where business_id = $1 and command = 'record.update' and subject_record_id = $2
          and outcome = 'applied' order by seq`,
      [harness.world.alpha, client.id],
    );
    expect(events.map((event) => event.changes)).toEqual([
      { version: 1, keys: ['billing_email'] },
      { version: 1, keys: ['billing_email', 'tier'] },
    ]);
    expect(JSON.stringify(events)).not.toContain('example.com');
  });

  it('record.get answers one revision: a change from a later revision than the record it read is not in its history', async () => {
    const client = await freshClient('One Revision Clinic');
    const saved = await update(client.id, client.revision, { billing_email: 'old@example.com' });
    expect(outcome(saved)).toEqual({ status: 200, code: 'ok' });
    const at = Number(detailOf(saved)['version']);
    // A write that commits between the record's read and its history's: its
    // change row is there, at a revision the record read does not have yet.
    await harness.world.db.admin.execute(
      `insert into public.record_field_changes
         (business_id, record_id, field_key, old_value, new_value, revision, actor_id, operation_id)
       values ($1, $2, 'billing_email', '"old@example.com"', '"new@example.com"', $3, $4, 's2650-3')`,
      [harness.world.alpha, client.id, at + 1, harness.world.ada.actorId],
    );
    const record = await recordOf(client.id);
    expect(record.revision).toBe(at);
    const email = fieldOf(record, 'billing_email');
    expect(email?.value).toBe('old@example.com');
    expect(email?.history?.map((change) => change['to'])).toEqual(['old@example.com']);
  });

  it('the same operationId sent again is answered from the first and writes nothing more', async () => {
    const client = await freshClient('Replay Clinic');
    const operationId = randomUUID();
    const body = { industry: 'Dental' };
    const first = await update(client.id, client.revision, body, { operationId });
    expect(outcome(first)).toEqual({ status: 200, code: 'ok' });
    const before = await stored();
    const again = await update(client.id, client.revision, body, { operationId });
    expect(outcome(again)).toEqual({ status: 200, code: 'ok' });
    expect(detailOf(again)).toEqual(detailOf(first));
    expect(await stored()).toEqual(before);
    expect(await changesOf(client.id)).toHaveLength(1);
  });

  it('a save from a revision someone else has moved on is refused VERSION_STALE and writes nothing', async () => {
    const client = await freshClient('Stale Clinic');
    const theirs = await update(client.id, client.revision, { phone: '07 4700 0000' });
    expect(outcome(theirs)).toEqual({ status: 200, code: 'ok' });
    const before = await stored();
    const mine = await update(client.id, client.revision, { phone: '07 4700 1111' });
    expect(outcome(mine)).toEqual({ status: 409, code: 'VERSION_STALE' });
    expect(await stored()).toEqual(before);
    expect(fieldOf(await recordOf(client.id), 'phone')?.value).toBe('07 4700 0000');
  });

  it('a bad ABN, email or website is refused FIELD_VALUE_INVALID naming the field, and nothing is written', async () => {
    const client = await freshClient('Checked Clinic');
    const cases: readonly [string, unknown][] = [
      ['abn', BAD_ABN],
      ['billing_email', 'accounts@'],
      ['website', 'javascript:alert(1)'],
      ['website', 'https://user:secret@example.com'],
      ['monthly_value', -5],
      ['owner', randomUUID()],
    ];
    for (const [key, value] of cases) {
      // oxlint-disable-next-line no-await-in-loop -- each case measured alone
      const before = await stored();
      // oxlint-disable-next-line no-await-in-loop
      const refused = await update(client.id, client.revision, { industry: 'Vet', [key]: value });
      expect(outcome(refused), `${key}=${String(value)}`).toEqual({
        status: 422,
        code: 'FIELD_VALUE_INVALID',
      });
      expect(refused.body['names'], key).toEqual([key]);
      // oxlint-disable-next-line no-await-in-loop
      expect(await stored(), key).toEqual(before);
    }
  });

  it('a field the client type does not have is refused by name, and nothing is written', async () => {
    const client = await freshClient('Unknown Field Clinic');
    const before = await stored();
    const refused = await update(client.id, client.revision, { shoe_size: '11' });
    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect(refused.body['names']).toEqual(['shoe_size']);
    expect(await stored()).toEqual(before);
  });

  it('a save naming no record is a missing field, FIELD_VALUE_INVALID (422), and nothing is written', async () => {
    const before = await stored();
    const refused = await as('/record/update', {
      operationId: randomUUID(),
      fields: { tier: 'Gold' },
    });
    expect(outcome(refused)).toEqual({ status: 422, code: 'FIELD_VALUE_INVALID' });
    expect(refused.body['names']).toEqual(['recordId']);
    expect(await stored()).toEqual(before);
  });

  it('client.create and record.create each make the client record with the client, sharing its id', async () => {
    const viaClient = await freshClient('Made Clinic');
    expect((await recordOf(viaClient.id)).recordId).toBe(viaClient.id);
    const viaRecord = await harness.asPerson('record.create', {
      operationId: randomUUID(),
      type: 'client',
      fields: { name: `Record Clinic ${randomUUID().slice(0, 6)}` },
    });
    expect(outcome(viaRecord)).toEqual({ status: 200, code: 'ok' });
    const id = String(viaRecord.body['recordId'] ?? detailOf(viaRecord)['clientId']);
    expect((await recordOf(id)).recordId).toBe(id);
  });

  it('RC-21: a field the business adds to its client type reads and saves with no code change', async () => {
    const { world } = harness;
    await world.db.admin.execute(
      `insert into public.field_defs
         (business_id, id, record_type_id, key, label, value_type, slot, write_mode,
          visibility_class, searchable, unique_value, origin)
       select t.business_id, gen_random_uuid(), t.id, 'referral_partner', 'Referral partner',
              'text', null, 'generic', 'internal', false, false, 'preset'
         from public.record_types t where t.business_id = $1 and t.key = 'client'`,
      [world.alpha],
    );
    const client = await freshClient('Conformance Clinic');
    const record = await recordOf(client.id);
    expect(record.fields.at(-1)).toMatchObject({
      key: 'referral_partner',
      label: 'Referral partner',
      format: 'text',
      value: null,
    });
    const saved = await update(client.id, record.revision, { referral_partner: 'Harbour Physio' });
    expect(outcome(saved)).toEqual({ status: 200, code: 'ok' });
    expect(fieldOf(await recordOf(client.id), 'referral_partner')?.value).toBe('Harbour Physio');
  });
});
