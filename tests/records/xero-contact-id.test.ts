// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: Xero contact id (#2643): a person with billing:manage sets, replaces and clears a client's Xero ContactID, shown unverified, each change kept with old and new and audited, a resend replayed; one ContactID to one client of a business, refused in plain words naming neither; not a GUID refused naming the field; no billing:manage, a client outside the grant, a stale step-up, an archived client, a task and nothing are refused and write nothing.
/* eslint-disable max-lines-per-function -- one suite on one world, its cases in order */
//
// #2643 (spec #2641, CS-12.30, RC-16; roadmap#980 answer 6): a person holding
// `billing:manage` pastes a client's Xero ContactID onto its record. It shows
// on the record marked unverified, can be replaced and cleared, each change
// audited and kept with its old and new id, and a resend replays. One
// ContactID maps to one client of a business; another business may hold the
// same one and neither sees the other's. A value that is not a GUID is refused
// naming the field. Each refusal writes nothing. Every name and id is made up.

import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import { tokenFor } from '../acceptance/cast.ts';
import {
  as,
  harness,
  outcome,
  tia,
  tiaToken,
  useClientsWorld,
} from '../authority/c32-clients-world.ts';
import { grantTo, WHOLE_BUSINESS } from '../commands/fixture.ts';
import { freshClient } from './client-record-world.ts';
import {
  atClient,
  auditedSets,
  billingHolder,
  contactId,
  idChangesOf,
  setXero,
  storedIds,
  xeroOf,
} from './xero-contact-id-world.ts';

useClientsWorld();

const ok = { status: 200, code: 'ok' };

describe.skipIf(serverUrl === undefined)("a client's Xero contact id, pasted by a person", () => {
  it('a person with billing:manage sets a ContactID; the record shows it unverified; clearing removes it; each change is audited with old and new; a resend replays', async () => {
    const client = await freshClient('Xero Clinic');
    const first = contactId();
    const second = contactId();
    const operationId = randomUUID();

    expect(outcome(await setXero(client.id, first.toUpperCase(), { operationId }))).toEqual(ok);
    expect(await xeroOf(client.id)).toEqual([
      expect.objectContaining({ system: 'xero', sourceId: first, verified: false }),
    ]);
    // The same request again replays the first answer and keeps no second change.
    const again = await setXero(client.id, first.toUpperCase(), { operationId });
    expect(outcome(again)).toEqual(ok);
    expect(await idChangesOf(client.id)).toHaveLength(1);

    expect(outcome(await setXero(client.id, second))).toEqual(ok);
    expect((await xeroOf(client.id)).map((id) => id.sourceId)).toEqual([second]);
    // Sending the id it holds changes nothing and keeps no change.
    expect(outcome(await setXero(client.id, second))).toEqual(ok);
    expect(outcome(await setXero(client.id, null))).toEqual(ok);
    expect(await xeroOf(client.id)).toEqual([]);

    const ada = harness.world.ada.actorId;
    expect(await idChangesOf(client.id)).toEqual([
      { from: null, to: first, actor: ada, op: operationId },
      { from: first, to: second, actor: ada, op: expect.any(String) },
      { from: second, to: null, actor: ada, op: expect.any(String) },
    ]);
    // Every applied attempt joins the audit chain, the replay and the no-change included.
    expect((await auditedSets(client.id)).map((event) => event.actor)).toEqual(
      Array.from({ length: 4 }, () => ada),
    );
  });

  it('the same ContactID on a second client of the business is refused in plain words, naming neither the client nor the id', async () => {
    const holder = await freshClient('Holding Clinic');
    const other = await freshClient('Second Clinic');
    const id = contactId();
    expect(outcome(await setXero(holder.id, id))).toEqual(ok);
    const before = await storedIds();
    const refused = await setXero(other.id, id.toUpperCase());
    expect(outcome(refused)).toEqual({ status: 409, code: 'UNIQUE_VALUE_TAKEN' });
    expect(refused.body['names']).toEqual(['sourceId']);
    expect(refused.text).toContain('already on another client');
    expect(refused.text).not.toContain(holder.id);
    expect(refused.text.toLowerCase()).not.toContain(id);
    expect(await storedIds()).toEqual(before);
    expect(await xeroOf(other.id)).toEqual([]);
    // Cleared on the holder, it may move.
    expect(outcome(await setXero(holder.id, null))).toEqual(ok);
    expect(outcome(await setXero(other.id, id))).toEqual(ok);
  });

  it('in another business the same ContactID is allowed, and neither business sees the other', async () => {
    const { world } = harness;
    const ours = await freshClient('Alpha Clinic');
    const bea = await billingHolder(world.bravo, 'bea_billing', WHOLE_BUSINESS);
    await world.db.app.withBusiness(world.bravo, async (tx) => {
      await grantTo(tx, bea.member, 'write', WHOLE_BUSINESS, false, 'record');
    });
    const theirs = await freshClient('Bravo Clinic', bea.token, 'bravo');
    const id = contactId();
    expect(outcome(await setXero(ours.id, id))).toEqual(ok);
    expect(outcome(await setXero(theirs.id, id, { token: bea.token, key: 'bravo' }))).toEqual(ok);
    expect((await xeroOf(ours.id)).map((one) => one.sourceId)).toEqual([id]);
    expect((await xeroOf(theirs.id, bea.token, 'bravo')).map((one) => one.sourceId)).toEqual([id]);
    // Across the boundary each record is not there at all.
    for (const [answer, who] of [
      [await setXero(theirs.id, contactId()), 'alpha naming bravo'],
      [await setXero(ours.id, null, { token: bea.token, key: 'bravo' }), 'bravo naming alpha'],
    ] as const) {
      expect(outcome(answer).status, who).toBe(404);
    }
    expect((await xeroOf(ours.id)).map((one) => one.sourceId)).toEqual([id]);
  });

  it('a value that is not a GUID, or a system that is not xero, is refused naming the field and writes nothing', async () => {
    const client = await freshClient('Malformed Clinic');
    const before = await storedIds();
    for (const value of [
      'not-a-guid',
      '',
      '  ',
      '{' + randomUUID() + '}',
      randomUUID().replaceAll('-', ''),
      randomUUID().slice(0, 35),
      randomUUID() + '0',
      'g' + randomUUID().slice(1),
      42,
      true,
      { id: randomUUID() },
      [randomUUID()],
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- each refusal measured alone
      const answer = await setXero(client.id, value);
      expect(outcome(answer), JSON.stringify(value)).toEqual({
        status: 422,
        code: 'FIELD_VALUE_INVALID',
      });
      expect(answer.body['names'], JSON.stringify(value)).toEqual(['sourceId']);
    }
    const system = await setXero(client.id, contactId(), { sourceSystem: 'myob' });
    expect(outcome(system).code).toBe('FIELD_VALUE_INVALID');
    expect(system.body['names']).toEqual(['sourceSystem']);
    expect(await storedIds()).toEqual(before);
  });

  it('refused, writing nothing: no billing:manage, a client outside the grant, an archived client, a stale step-up', async () => {
    const { world } = harness;
    const client = await freshClient('Refusing Clinic');
    const outside = await freshClient('Outside Clinic');
    const archived = await freshClient('Archived Clinic');
    // Tia holds billing:manage at `client` only; Mia holds task keys alone.
    await world.db.app.withBusiness(world.alpha, async (tx) => {
      await grantTo(tx, tia, 'manage', atClient(client.id), false, 'billing');
      await grantTo(tx, tia, 'write', atClient(outside.id), false, 'record');
    });
    const tiaStepped = await tokenFor(tia.presented.subject, { secondFactor: true });
    const archivedNow = await setXero(archived.id, contactId());
    expect(outcome(archivedNow)).toEqual(ok);
    const archiving = await as('/client/archive', {
      operationId: randomUUID(),
      clientId: archived.id,
    });
    expect(outcome(archiving)).toEqual(ok);

    const before = await storedIds();
    const cases = [
      [
        'no billing:manage (task keys only)',
        await setXero(client.id, contactId(), { token: world.mia.token }),
        403,
      ],
      // Tia holds record:write there, and billing:manage at another client only.
      [
        'a client outside the billing grant',
        await setXero(outside.id, contactId(), { token: tiaStepped }),
        403,
      ],
      [
        'no second factor in the window',
        await setXero(client.id, contactId(), { token: tiaToken }),
        403,
      ],
      ['an archived client', await setXero(archived.id, null), 409],
      ['an archived client, a new id', await setXero(archived.id, contactId()), 409],
      ['a task, not a client', await setXero(harness.alphaTask.id, contactId()), 404],
      ['no such record', await setXero(randomUUID(), contactId()), 404],
    ] as const;
    for (const [why, answer, status] of cases) {
      expect(outcome(answer).status, why).toBe(status);
    }
    expect(outcome(cases[3][1]).code).toBe('CLIENT_ARCHIVED');
    expect(await storedIds()).toEqual(before);
    // The grant reaches its own client.
    expect(outcome(await setXero(client.id, contactId(), { token: tiaStepped }))).toEqual(ok);
  });

  // The director's answer to ORCH-2679-RACE-2: the change log of a money id is
  // append-only for the application, and its record key keeps guarding it, so
  // a bug that deletes a client record fails instead of taking the log along.
  it('the application connection cannot delete a kept change, nor the record a Xero id hangs on', async () => {
    const { world } = harness;
    const client = await freshClient('Kept Log Clinic');
    expect(outcome(await setXero(client.id, contactId()))).toEqual(ok);
    const before = await storedIds();
    const failure = async (statement: string): Promise<Record<string, unknown>> => {
      try {
        await world.db.app.withBusiness(world.alpha, async (tx) => {
          await tx.query(statement, [world.alpha, client.id]);
        });
      } catch (error) {
        const { code, constraint_name: constraint } = error as Record<string, unknown>;
        return { code, constraint };
      }
      return { code: 'none' };
    };
    expect(
      await failure(
        'delete from public.record_external_id_changes where business_id = $1 and record_id = $2',
      ),
    ).toEqual({ code: '42501', constraint: undefined });
    const record = await failure('delete from public.records where business_id = $1 and id = $2');
    expect(record['code']).toBe('23503');
    expect(['record_external_ids_record_fkey', 'record_external_id_changes_record_fkey']).toContain(
      record['constraint'],
    );
    expect(await storedIds()).toEqual(before);
    expect(await idChangesOf(client.id)).toHaveLength(1);
  });

  // S2679-1: the change log keeps the command's operation identity exactly as
  // sent, as record_field_changes does: an operationId is any text, and an
  // upper-case one stays upper-case.
  it('the operation id is kept exactly as sent, text or any case, and its resend replays', async () => {
    const client = await freshClient('Operation Clinic');
    const first = contactId();
    const named = `crm-2643-paste-${randomUUID()}`;
    expect(outcome(await setXero(client.id, first, { operationId: named }))).toEqual(ok);
    expect(outcome(await setXero(client.id, first, { operationId: named }))).toEqual(ok);
    const upper = randomUUID().toUpperCase();
    expect(outcome(await setXero(client.id, contactId(), { operationId: upper }))).toEqual(ok);
    expect((await idChangesOf(client.id)).map(({ op }) => op)).toEqual([named, upper]);
  });

  // S2679-2: the change log is keyed by business, then id, like every key on
  // the two tables, so no business's change row can stand in another's way.
  it('the change log is keyed by business, then id', async () => {
    const [key] = await harness.world.db.admin.execute<{ readonly def: string }>(
      `select pg_get_constraintdef(oid) as def from pg_constraint
        where conrelid = 'public.record_external_id_changes'::regclass and contype = 'p'`,
    );
    expect(key?.def).toBe('PRIMARY KEY (business_id, id)');
  });
});
