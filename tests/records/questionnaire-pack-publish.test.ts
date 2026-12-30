// SPDX-License-Identifier: AGPL-3.0-only
/* eslint-disable max-lines-per-function -- one suite on one world, its cases in order */
//
// The operator publishes a client's first voice pack (#2739): the package made from the handoff
// is stored whole, a resend answers as the first did, and a second publish, another round, an
// older source, a wrong shape and a client that has not submitted or is archived are each
// refused by name with nothing written. No text of a pack or an answer is in a refusal or an
// audit row. The application may never change or remove a pack; erasing the client's record,
// as the privacy runbook does it, takes the pack and leaves every other. All made up.

import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { connect, type BusinessId } from '../../packages/core-records/src/tenancy/database.ts';
import { serverUrl } from '../acceptance/world.ts';
import { as, harness, outcome, useClientsWorld } from '../authority/c32-clients-world.ts';
import { answer, clientPerson, cliAs, cliCode, said } from './brand-voice-world.ts';
import { READY_AT, fill, filledCodes, submit } from './brand-voice-submit-world.ts';
import { grantManageAtClient } from './brand-voice-upgrade-world.ts';
import { eraseIn } from './client-voice-erasure-world.ts';
import { freshClient } from './client-record-world.ts';
import {
  annotate,
  referenceClient,
  scannedComplete,
  send,
  start,
} from './client-references-world.ts';
import { MEDIA_STORE } from '../acceptance/media-envelope.ts';
import {
  OK,
  grantDocs,
  handoffFingerprint,
  packBody,
  packCount,
  packsStored,
  publish,
  submittedClient,
} from './questionnaire-pack-world.ts';

useClientsWorld();

const PACK = 'CANARY-pack-text';

describe.skipIf(serverUrl === undefined)('publishing a voice pack', () => {
  it('stores the package whole on its client, audits it without a word of it, and answers a resend as the first', async () => {
    const client = await submittedClient('Pack Published');
    const body = packBody(client.clientId, await handoffFingerprint(client.clientId), PACK);
    const first = await publish(body);
    expect(outcome(first)).toEqual(OK);
    expect(first.body['detail']).toMatchObject({ clientId: client.clientId, round: 0 });
    expect(first.text).not.toContain(PACK);

    const rows = await harness.world.db.admin.execute<Record<string, unknown>>(
      'select * from public.brand_voice_packs where client_id = $1',
      [client.clientId],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      business_id: harness.world.alpha,
      round: 0,
      fingerprint: body.fingerprint,
      parts: body.parts,
      samples: body.samples,
      published_by_actor_id: harness.world.ada.actorId,
    });

    const again = await publish(body);
    expect(outcome(again)).toEqual(OK);
    expect(again.body['detail']).toEqual(first.body['detail']);
    expect(await packCount(client.clientId)).toBe(1);

    const audited = await harness.world.db.admin.execute<Record<string, unknown>>(
      "select * from public.audit_events where command = 'voice_pack.publish' and operation_id = $1",
      [body.operationId],
    );
    expect(audited.map((row) => row['outcome'])).toContain('applied');
    for (const text of [PACK, client.marker]) expect(JSON.stringify(audited)).not.toContain(text);
  });

  it('refuses a second pack for a round and any round but the first, and keeps the pack there', async () => {
    const client = await submittedClient('Pack Rounds');
    const fingerprint = await handoffFingerprint(client.clientId);
    for (const round of [1, 2, 3]) {
      // oxlint-disable-next-line no-await-in-loop -- one round after another
      const refused = await publish({ ...packBody(client.clientId, fingerprint), round });
      expect(outcome(refused)).toEqual({ status: 409, code: 'VOICE_PACK_ROUND_NOT_OPEN' });
    }
    expect(await packCount(client.clientId)).toBe(0);
    expect(outcome(await publish(packBody(client.clientId, fingerprint)))).toEqual(OK);
    const before = await packsStored();
    const second = await publish(packBody(client.clientId, fingerprint, 'Another pack'));
    expect(outcome(second)).toEqual({ status: 409, code: 'VOICE_PACK_ROUND_TAKEN' });
    expect(await packsStored()).toBe(before);
  });

  it('refuses a package whose shape is wrong, naming the field and quoting nothing', async () => {
    const client = await submittedClient('Pack Shape');
    const good = packBody(client.clientId, await handoffFingerprint(client.clientId), PACK);
    const before = await packsStored();
    for (const [field, value] of [
      ['round', 1.5],
      ['round', '0'],
      ['fingerprint', PACK],
      ['parts', { guide: PACK }],
      ['samples', [PACK]],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one wrong field after another
      const refused = await publish({ ...good, operationId: randomUUID(), [field]: value });
      expect(outcome(refused), field).toEqual({ status: 422, code: 'FIELD_VALUE_INVALID' });
      expect(refused.body['names'], field).toEqual([field]);
      expect(refused.text, field).not.toContain(PACK);
    }
    const kept = await harness.world.db.admin.execute<Record<string, unknown>>(
      "select * from public.audit_events where command = 'voice_pack.publish'",
    );
    expect(JSON.stringify(kept)).not.toContain(PACK);
    expect(await packsStored()).toBe(before);
  });
});

describe.skipIf(serverUrl === undefined)('a voice pack and what it was made from', () => {
  it('a changed answer is refused before and after it is submitted, and the new handoff publishes', async () => {
    const client = await submittedClient('Pack Answer Changed');
    const { token } = client.person;
    const old = await handoffFingerprint(client.clientId);
    const code = filledCodes(1)[0] ?? '';
    const changed = await answer(client.clientId, code, said('', '', 'Changed'), { token });
    expect(outcome(changed)).toEqual(OK);
    expect(outcome(await publish(packBody(client.clientId, old)))).toEqual({
      status: 409,
      code: 'VOICE_ANSWERS_CHANGED',
    });
    expect(outcome(await submit(client.clientId, { token }))).toEqual(OK);
    expect(outcome(await publish(packBody(client.clientId, old)))).toEqual({
      status: 409,
      code: 'VOICE_PACK_SOURCE_CHANGED',
    });
    expect(await packCount(client.clientId)).toBe(0);
    const fresh = await handoffFingerprint(client.clientId);
    expect(outcome(await publish(packBody(client.clientId, fresh)))).toEqual(OK);
  });

  it('submitting the same answers again keeps the package good', async () => {
    const client = await submittedClient('Pack Submitted Again');
    const fingerprint = await handoffFingerprint(client.clientId);
    expect(outcome(await submit(client.clientId, { token: client.person.token }))).toEqual(OK);
    expect(await handoffFingerprint(client.clientId)).toBe(fingerprint);
    expect(outcome(await publish(packBody(client.clientId, fingerprint)))).toEqual(OK);
  });

  it('a changed note on a reference file is refused by name', async () => {
    const clientId = await referenceClient();
    const upload = await start(clientId);
    send(upload.detail);
    expect(outcome(await scannedComplete(upload.referenceId))).toEqual(OK);
    const person = await clientPerson(clientId);
    await fill(clientId, READY_AT, person.actorId, 'A made-up answer');
    expect(outcome(await submit(clientId, { token: person.token }))).toEqual(OK);
    const old = await handoffFingerprint(clientId);
    const noted = await annotate(upload.referenceId, 'likes', 'A new made-up note');
    expect(outcome(noted)).toEqual(OK);
    expect(outcome(await publish(packBody(clientId, old)))).toEqual({
      status: 409,
      code: 'VOICE_PACK_SOURCE_CHANGED',
    });
    const fresh = await handoffFingerprint(clientId);
    expect(fresh).not.toBe(old);
    expect(outcome(await publish(packBody(clientId, fresh)))).toEqual(OK);
  });

  it('a file the hand-over leaves out holds up no pack, and one replaced afterwards does', async () => {
    const clientId = await referenceClient();
    const upload = await start(clientId);
    send(upload.detail);
    expect(outcome(await scannedComplete(upload.referenceId))).toEqual(OK);
    const person = await clientPerson(clientId);
    await fill(clientId, READY_AT, person.actorId, 'A made-up answer');
    expect(outcome(await submit(clientId, { token: person.token }))).toEqual(OK);
    const whole = await handoffFingerprint(clientId);

    const [row] = await harness.world.db.admin.execute<{ readonly object_key: string }>(
      'select object_key from public.client_references where id = $1',
      [upload.referenceId],
    );
    MEDIA_STORE.objects.set(String(row?.object_key), new TextEncoder().encode('Other bytes'));
    expect(outcome(await publish(packBody(clientId, whole)))).toEqual({
      status: 409,
      code: 'VOICE_PACK_SOURCE_CHANGED',
    });
    const without = await handoffFingerprint(clientId);
    expect(without).not.toBe(whole);
    expect(outcome(await publish(packBody(clientId, without)))).toEqual(OK);
  });

  it('a client who has not submitted, and an archived one, get no pack', async () => {
    const unsubmitted = await freshClient('Pack Unsubmitted');
    expect(outcome(await publish(packBody(unsubmitted.id, '0'.repeat(64))))).toEqual({
      status: 409,
      code: 'VOICE_NOT_SUBMITTED',
    });
    const client = await submittedClient('Pack Archived');
    const body = packBody(client.clientId, await handoffFingerprint(client.clientId));
    const archived = await as('/client/archive', {
      operationId: randomUUID(),
      clientId: client.clientId,
    });
    expect(outcome(archived)).toEqual(OK);
    expect(outcome(await publish(body))).toEqual({ status: 409, code: 'CLIENT_ARCHIVED' });
    expect(await packCount(client.clientId)).toBe(0);
  });

  it('the command line publishes the same package', async () => {
    const client = await submittedClient('Pack Command Line');
    const body = packBody(client.clientId, await handoffFingerprint(client.clientId));
    const sent = await cliAs(harness.world.ada.token).run('voice_pack.publish', { ...body });
    expect([sent.status, cliCode(sent)]).toEqual([200, 'ok']);
    expect(await packCount(client.clientId)).toBe(1);
  });
});

/** What the application gets for a statement of its own: done, or the database’s code. */
const attempt = async (statement: string, values: readonly unknown[]): Promise<string> =>
  await harness.world.db.app
    .withBusiness(harness.world.alpha, async (tx) => await tx.query(statement, [...values]))
    .then(
      () => 'done',
      (error: unknown) => String((error as { readonly code?: unknown }).code),
    );

describe.skipIf(serverUrl === undefined)('a published voice pack', () => {
  it('the application can neither change nor remove one, nor name another client’s submission', async () => {
    const client = await submittedClient('Pack Kept');
    const other = await submittedClient('Pack Kept Other');
    const body = packBody(client.clientId, await handoffFingerprint(client.clientId));
    expect(outcome(await publish(body))).toEqual(OK);
    const before = await packsStored();
    const denied = '42501';
    expect(
      await attempt('update public.brand_voice_packs set round = 1 where client_id = $1', [
        client.clientId,
      ]),
    ).toBe(denied);
    expect(
      await attempt('delete from public.brand_voice_packs where client_id = $1', [client.clientId]),
    ).toBe(denied);
    expect(
      await attempt(
        `insert into public.brand_voice_packs
           (business_id, client_id, questionnaire_version, round, submission_id, fingerprint,
            parts, samples, published_by_actor_id, operation_id)
         select business_id, $1::uuid, questionnaire_version, 0, submission_id, fingerprint,
                parts, samples, published_by_actor_id, 'crossed'
           from public.brand_voice_packs where client_id = $2::uuid`,
        [other.clientId, client.clientId],
      ),
    ).toBe('23503');
    expect(await packsStored()).toBe(before);
  });

  it('goes with its client’s record in the runbook’s erasure, and no other pack does', async () => {
    const erased = await submittedClient('Pack Erased');
    const kept = await submittedClient('Pack Not Erased');
    const bravos = await submittedClient('Pack Bravo Not Erased', 'bravo');
    await grantManageAtClient(harness.world.bea, undefined, 'bravo');
    await grantDocs(harness.world.bea, 'bravo');
    for (const { clientId, key } of [erased, kept, bravos]) {
      const token = key === 'alpha' ? harness.world.ada.token : harness.world.bea.token;
      // oxlint-disable-next-line no-await-in-loop -- one client after another
      const body = packBody(clientId, await handoffFingerprint(clientId, key));
      // oxlint-disable-next-line no-await-in-loop -- one client after another
      expect(outcome(await publish(body, token, key))).toEqual(OK);
    }
    const connection = connect(harness.world.db.appUrl, { source: 'erasure' });
    try {
      const { alpha } = harness.world;
      await connection.withBusiness(alpha as BusinessId, async (tx) => {
        await eraseIn(tx, alpha, erased.clientId);
      });
    } finally {
      await connection.close();
    }
    expect(await packCount(erased.clientId)).toBe(0);
    expect(await packCount(kept.clientId)).toBe(1);
    expect(await packCount(bravos.clientId)).toBe(1);
  });
});
