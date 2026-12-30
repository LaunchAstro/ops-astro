// SPDX-License-Identifier: AGPL-3.0-only
import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { tokenFor } from '../acceptance/cast.ts';
import { serverUrl } from '../acceptance/world.ts';
import { MEDIA_STORE } from '../acceptance/media-envelope.ts';
import { as, harness, tia, tiaToken, useClientsWorld } from '../authority/c32-clients-world.ts';
import { enrol } from '../commands/fixture.ts';
import { clientPerson, grantAtClient } from './brand-voice-world.ts';
import { READY_AT, fill, submit } from './brand-voice-submit-world.ts';
import { getRecord } from './client-record-world.ts';
import { PDF, referenceClient, scannedComplete, send, start } from './client-references-world.ts';

useClientsWorld();
const test = it.skipIf(serverUrl === undefined);

async function submittedFile() {
  const clientId = await referenceClient();
  const upload = await start(clientId);
  send(upload.detail);
  expect((await scannedComplete(upload.referenceId)).status).toBe(200);
  const person = await clientPerson(clientId);
  await fill(clientId, READY_AT, person.actorId, 'CANARY-durable-removal');
  expect((await submit(clientId, { token: person.token })).status).toBe(200);
  await grantAtClient(tia, clientId, 'questionnaire', 'read');
  return { clientId, referenceId: upload.referenceId };
}

/** The admin connection cannot see the command transaction's uncommitted preparation. */
async function committed(referenceId: string, operationId: string) {
  const { world } = harness;
  const [row] = await world.db.admin.execute<{
    readonly status: string;
    readonly scan_engine: string | null;
    readonly scanned_at: Date | null;
    readonly preparations: number;
    readonly receipts: number;
  }>(
    `select r.status, r.scan_engine, r.scanned_at,
       (select count(*)::int from public.audit_events a
         where a.business_id = r.business_id and a.operation_id = $3
           and a.command = 'reference.remove_prepared' and a.outcome = 'applied') as preparations,
       (select count(*)::int from public.operations o
         where o.business_id = r.business_id and o.operation_id = $3) as receipts
     from public.client_references r where r.business_id = $1 and r.id = $2`,
    [world.alpha, referenceId, operationId],
  );
  return row;
}

const prepared = {
  status: 'removing',
  scan_engine: null,
  scanned_at: null,
  preparations: 1,
  receipts: 0,
};

async function failRemovalAudit(operationId: string): Promise<() => Promise<void>> {
  if (!/^[0-9a-f-]{36}$/u.test(operationId)) throw new Error('Needs a generated operation id');
  const { admin } = harness.world.db;
  await admin.execute(`create function public.reference_removal_durable_fail() returns trigger
    language plpgsql as $$ begin raise exception 'REFERENCE_REMOVAL_AUDIT_FAILURE'; end $$`);
  try {
    await admin.execute(`create trigger reference_removal_durable_fail
      before insert on public.audit_events for each row
      when (new.operation_id = '${operationId}' and new.command = 'reference.remove'
        and new.outcome = 'applied') execute function public.reference_removal_durable_fail()`);
  } catch (cause) {
    await admin.execute('drop function public.reference_removal_durable_fail()');
    throw cause;
  }
  return async () => {
    try {
      await admin.execute('drop trigger reference_removal_durable_fail on public.audit_events');
    } finally {
      await admin.execute('drop function public.reference_removal_durable_fail()');
    }
  };
}

async function withheld(file: { readonly clientId: string; readonly referenceId: string }) {
  expect((await as('/reference/list', { clientId: file.clientId }, tiaToken)).body).toMatchObject({
    references: [{ referenceId: file.referenceId, status: 'removing' }],
  });
  // The owner, who may remove it, still finds it to retry; nobody can read its bytes.
  expect((await as('/reference/list', { clientId: file.clientId })).body).toMatchObject({
    references: [{ referenceId: file.referenceId, status: 'removing' }],
  });
  expect((await getRecord(file.clientId)).body).toHaveProperty('referenceCount', 0);
  expect((await as('/reference/sign_read', { referenceId: file.referenceId })).code).toBe(
    'REFERENCE_NOT_READY',
  );
  const handoff = await as('/questionnaire/handoff', { clientId: file.clientId });
  expect(handoff.status).toBe(200);
  expect(handoff.body).toHaveProperty('handoff.references', []);
}

type SubmittedFile = Awaited<ReturnType<typeof submittedFile>>;
type RemovalRequest = Readonly<{ operationId: string; referenceId: string }>;

/** A prepared removal's identity refuses another reference or command, and touches no bytes. */
async function expectIdentityReuseRefused(
  file: SubmittedFile,
  request: RemovalRequest,
): Promise<void> {
  const other = await submittedFile();
  const beforeReuse = MEDIA_STORE.calls.length;
  expect(
    (
      await as('/reference/remove', {
        ...request,
        referenceId: other.referenceId,
      })
    ).code,
  ).toBe('OPERATION_ID_REUSED');
  expect(
    (
      await as('/reference/annotate', {
        ...request,
        field: 'likes',
        value: 'Cannot reuse a prepared removal identity',
      })
    ).code,
  ).toBe('OPERATION_ID_REUSED');
  expect(MEDIA_STORE.calls).toHaveLength(beforeReuse);
  expect(await committed(other.referenceId, request.operationId)).toMatchObject({
    status: 'ready',
    preparations: 1,
    receipts: 0,
  });
  expect(await committed(file.referenceId, request.operationId)).toEqual(prepared);
}

/** The same removal retried settles once: one receipt, and a replay touches no bytes. */
async function expectRetrySettles(file: SubmittedFile, request: RemovalRequest): Promise<void> {
  const retry = await as('/reference/remove', request);
  expect(retry.status).toBe(200);
  expect(retry.body).toHaveProperty('detail.removed', true);
  expect(await committed(file.referenceId, request.operationId)).toBeUndefined();
  const calls = MEDIA_STORE.calls.length;
  expect((await as('/reference/remove', request)).body).toEqual(retry.body);
  expect(MEDIA_STORE.calls).toHaveLength(calls);
  const [receipt] = await harness.world.db.admin.execute<{ readonly count: number }>(
    `select count(*)::int as count from public.operations
      where business_id = $1 and operation_id = $2 and outcome = 'applied'`,
    [harness.world.alpha, request.operationId],
  );
  expect(receipt?.count).toBe(1);
}

test('removal is durably unavailable before deleting bytes and survives the final audit rollback', async () => {
  const file = await submittedFile();
  const request = { operationId: randomUUID(), referenceId: file.referenceId };
  const signed = await as('/reference/sign_read', { referenceId: file.referenceId });
  expect(signed.status).toBe(200);
  const url = String(signed.body['url']);
  expect(MEDIA_STORE.send('GET', url, new Uint8Array())).toEqual({ status: 200, body: PDF });
  const undo = await failRemovalAudit(request.operationId);
  const original = MEDIA_STORE.remove.bind(MEDIA_STORE);
  let beforeDelete: Awaited<ReturnType<typeof committed>>;
  let deleted = false;
  const erase = vi.spyOn(MEDIA_STORE, 'remove').mockImplementationOnce(async (key) => {
    beforeDelete = await committed(file.referenceId, request.operationId);
    deleted = await original(key);
    return deleted;
  });
  try {
    const answer = await as('/reference/remove', request);
    expect(answer.status).toBe(500);
    expect(answer.text).not.toContain('REFERENCE_REMOVAL_AUDIT_FAILURE');
  } finally {
    erase.mockRestore();
    await undo();
  }
  expect(deleted).toBe(true);
  expect(beforeDelete).toEqual(prepared);
  expect(MEDIA_STORE.send('GET', url, new Uint8Array()).status).toBe(404);
  expect(await committed(file.referenceId, request.operationId)).toEqual(prepared);
  await withheld(file);
  expect((await scannedComplete(file.referenceId)).code).toBe('UPLOAD_NOT_OPEN');

  await expectIdentityReuseRefused(file, request);
  await expectRetrySettles(file, request);
});

test('a pending multipart removal cannot resume or complete, and a cleanup retry aborts it', async () => {
  const clientId = await referenceClient();
  const upload = await start(clientId);
  send(upload.detail);
  const resumeRequest = { operationId: randomUUID(), referenceId: upload.referenceId };
  expect((await as('/reference/upload_parts', resumeRequest, tiaToken)).status).toBe(200);
  const request = { operationId: randomUUID(), referenceId: upload.referenceId };
  let beforeAbort: Awaited<ReturnType<typeof committed>>;
  const abort = vi.spyOn(MEDIA_STORE, 'abort').mockImplementationOnce(async () => {
    beforeAbort = await committed(upload.referenceId, request.operationId);
    throw new Error('PRIVATE_ABORT_ACK_CANARY');
  });
  try {
    const removed = await as('/reference/remove', request);
    expect(removed.code).toBe('STORE_REFUSED');
    expect(removed.text).not.toContain('PRIVATE_ABORT_ACK_CANARY');
  } finally {
    abort.mockRestore();
  }
  expect(beforeAbort).toEqual(prepared);
  expect(await committed(upload.referenceId, request.operationId)).toMatchObject({
    status: 'removing',
    scan_engine: null,
    scanned_at: null,
  });
  const beforeUploads = MEDIA_STORE.calls.length;
  expect((await scannedComplete(upload.referenceId)).code).toBe('UPLOAD_NOT_OPEN');
  const parts = await as(
    '/reference/upload_parts',
    { operationId: randomUUID(), referenceId: upload.referenceId },
    tiaToken,
  );
  expect(parts.code).toBe('UPLOAD_NOT_OPEN');
  expect((await as('/reference/upload_parts', resumeRequest, tiaToken)).code).toBe(
    'UPLOAD_NOT_OPEN',
  );
  expect((await as('/reference/upload_start', upload.body, tiaToken)).code).toBe('UPLOAD_NOT_OPEN');
  expect(MEDIA_STORE.calls).toHaveLength(beforeUploads);
  const retried = await as('/reference/remove', {
    operationId: randomUUID(),
    referenceId: upload.referenceId,
  });
  expect(retried.status).toBe(200);
  expect(MEDIA_STORE.calls.slice(beforeUploads)).toEqual(['abort', 'remove']);
  expect(await committed(upload.referenceId, request.operationId)).toBeUndefined();
  const signed = upload.detail['parts'] as readonly { readonly url: string }[];
  expect(MEDIA_STORE.send('PUT', String(signed[0]?.url), PDF).status).toBe(404);
});

/** The answer to a removal the store fails once, at `stopsAt`. */
async function stopped(stopsAt: 'remove' | 'abort', request: Readonly<Record<string, unknown>>) {
  const erase = vi
    .spyOn(MEDIA_STORE, stopsAt)
    .mockImplementationOnce(async () => await Promise.reject(new Error('PRIVATE_REMOVE_CANARY')));
  try {
    return await as('/reference/remove', request);
  } finally {
    erase.mockRestore();
  }
}

// A pending upload stops at the store's `abort`, a ready file at its `remove` (#3981).
test.each([
  ['ready', 'remove'],
  ['pending', 'abort'],
] as const)("an owner ends another's %s file's removal, stopped at %s", async (state, stopsAt) => {
  const clientId = await referenceClient();
  await grantAtClient(tia, clientId, 'questionnaire', 'read');
  const upload = await start(clientId);
  if (state === 'ready') {
    send(upload.detail);
    expect((await scannedComplete(upload.referenceId)).status).toBe(200);
  }
  const first = { operationId: randomUUID(), referenceId: upload.referenceId };
  const refused = await stopped(stopsAt, first);
  expect(refused.code).toBe('STORE_REFUSED');
  expect(refused.text).not.toContain('PRIVATE_REMOVE_CANARY');

  const listed = { references: [{ referenceId: upload.referenceId, status: 'removing' }] };
  expect((await as('/reference/list', { clientId })).body).toMatchObject(listed);
  expect((await as('/reference/list', { clientId }, tiaToken)).body).toMatchObject(listed);
  // Reading another client finds nothing here; reading this one shows no removal under way.
  const teammate = await enrol(harness.world.db.app, harness.world.alpha, 'removal-teammate');
  const teammateToken = await tokenFor(teammate.presented.subject);
  await grantAtClient(teammate, await referenceClient(), 'questionnaire', 'read');
  const outside = await as('/reference/list', { clientId }, teammateToken);
  expect(outside.code).toBe('NOT_FOUND');
  expect(outside.text).not.toContain(upload.referenceId);
  const signed = () =>
    as('/reference/sign_read', { referenceId: upload.referenceId }, teammateToken);
  expect((await signed()).code).toBe('NOT_FOUND');
  await grantAtClient(teammate, clientId, 'questionnaire', 'read');
  const reading = await as('/reference/list', { clientId }, teammateToken);
  expect(reading.status).toBe(200);
  expect(reading.body).toHaveProperty('references', []);
  expect((await signed()).code).toBe('NOT_FOUND');
  expect((await getRecord(clientId)).body).toHaveProperty('referenceCount', 0);
  expect((await as('/reference/sign_read', { referenceId: upload.referenceId })).code).toBe(
    'REFERENCE_NOT_READY',
  );

  const calls = MEDIA_STORE.calls.length;
  expect((await as('/reference/remove', first)).body).toEqual(refused.body);
  expect(MEDIA_STORE.calls).toHaveLength(calls);

  const fresh = await as('/reference/remove', {
    operationId: randomUUID(),
    referenceId: upload.referenceId,
  });
  expect(fresh.status).toBe(200);
  expect(fresh.body).toHaveProperty('detail.removed', true);
  expect((await as('/reference/list', { clientId })).body).toMatchObject({ references: [] });
});
