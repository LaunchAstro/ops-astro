// SPDX-License-Identifier: AGPL-3.0-only
//
// #3187: a reference upload command waits a bounded time for a database lock. A fixture holds the
// lock for as long as the case runs, so only the command's own bound can end its wait. What lapsed
// has changed nothing, holds nothing and has not spent its operation: sent again, it applies.

import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { withMediaStore, withReferenceScanner } from '../../packages/core-commands/src/index.ts';
import type { CommandResult } from '../../packages/core-commands/src/commands/register-store.ts';
import { advisoryLock } from '../../packages/core-records/src/tenancy/database.ts';
import { MEDIA_STORE } from '../acceptance/media-envelope.ts';
import { serverUrl } from '../acceptance/world.ts';
import { harness, tia, useClientsWorld } from '../authority/c32-clients-world.ts';
import { hold } from '../support/lock-waits.ts';
import { holdClient, sendOwn } from './brand-voice-submit-racers.ts';
import {
  PASS_SCAN,
  referenceClient,
  rows,
  send,
  start,
  startBody,
} from './client-references-world.ts';

useClientsWorld();
const test = it.skipIf(serverUrl === undefined);

type Body = Readonly<Record<string, unknown>> & { readonly operationId: string };

const sendAsTia = async (body: Body): Promise<CommandResult> =>
  await withReferenceScanner(PASS_SCAN, () =>
    withMediaStore(MEDIA_STORE, () =>
      sendOwn(harness.world.db.appUrl, harness.world.alpha, tia, body),
    ),
  );

/** What the business keeps of an operation: its audit outcomes, and its register rows. */
async function kept(operationId: string) {
  const [row] = await harness.world.db.admin.execute<{
    readonly outcomes: string | null;
    readonly receipts: number;
  }>(
    `select (select string_agg(outcome, ',' order by seq) from public.audit_events
              where operation_id = $1) as outcomes,
            (select count(*)::int from public.operations where operation_id = $1) as receipts`,
    [operationId],
  );
  return row;
}

test('a completion queued on its client lapses with the reference pending, then applies when sent again', async () => {
  const { world } = harness;
  const clientId = await referenceClient();
  const upload = await start(clientId);
  send(upload.detail);
  const body = {
    command: 'reference.upload_complete',
    operationId: randomUUID(),
    referenceId: upload.referenceId,
  };
  const calls = MEDIA_STORE.calls.length;
  const held = await holdClient(world.db.appUrl, world.alpha, clientId);
  try {
    await expect(sendAsTia(body)).rejects.toMatchObject({ code: '55P03' });
  } finally {
    await held.letGo();
  }
  expect(MEDIA_STORE.calls).toHaveLength(calls);
  expect((await rows(clientId))[0]?.status).toBe('pending');
  expect(await kept(body.operationId)).toEqual({ outcomes: 'failed', receipts: 0 });
  expect(await sendAsTia(body)).toMatchObject({ detail: { status: 'ready' } });
});

test("a start queued on the business's lock lapses, letting its client go, and opens no upload", async () => {
  const { world } = harness;
  const clientId = await referenceClient();
  const body = { command: 'reference.upload_start', ...startBody(clientId) };
  const calls = MEDIA_STORE.calls.length;
  const held = await hold(world.db.appUrl, world.alpha, async (tx) => {
    await advisoryLock(tx, tx.businessId.toLowerCase());
  });
  try {
    await expect(sendAsTia(body)).rejects.toMatchObject({ code: '55P03' });
    // The business is still held; the client the start had locked is not.
    await world.db.app.withBusiness(world.alpha, (tx) =>
      tx.query('select 1 from public.clients where id = $1 for update nowait', [clientId]),
    );
  } finally {
    await held.letGo();
  }
  expect(MEDIA_STORE.calls).toHaveLength(calls);
  expect(await rows(clientId)).toEqual([]);
  expect((await kept(body.operationId))?.receipts).toBe(0);
  expect(await sendAsTia(body)).toMatchObject({ detail: { status: 'pending' } });
});
