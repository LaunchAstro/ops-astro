// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: Separate database connections order completing, annotating and submitting against uploads through the client lock.
import { expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { connect, type TenantQuery } from '../../packages/core-records/src/tenancy/database.ts';
import {
  completeReferenceUpload,
  startReferenceUpload,
} from '../../packages/core-records/src/voice/reference-uploads.ts';
import {
  annotateReference,
  type ReferenceJudge,
} from '../../packages/core-records/src/voice/references.ts';
import { submitVoiceQuestionnaire } from '../../packages/core-records/src/voice/submissions-store.ts';
import { serverUrl } from '../acceptance/world.ts';
import { MEDIA_STORE } from '../acceptance/media-envelope.ts';
import { as, harness, tia, tiaToken, useClientsWorld } from '../authority/c32-clients-world.ts';
import { holdClient } from './brand-voice-submit-racers.ts';
import { gate, waitingOn } from '../support/lock-waits.ts';
import { fill, READY_AT } from './brand-voice-submit-world.ts';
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
// oxlint-disable-next-line unicorn/no-useless-undefined -- ReferenceJudge requires an explicit undefined result
const allowed = vi.fn<ReferenceJudge>().mockResolvedValue(undefined);

async function own<T>(work: (tx: TenantQuery) => Promise<T>): Promise<T> {
  const { world } = harness;
  const connection = connect(world.db.appUrl, { source: 'reference-racer' });
  try {
    return await connection.withBusiness(world.alpha, work);
  } finally {
    await connection.close();
  }
}

const completeOwn = (referenceId: string) =>
  own((tx) =>
    completeReferenceUpload(tx, referenceId, tia.personId, MEDIA_STORE, PASS_SCAN, allowed),
  );
const annotateOwn = (referenceId: string) =>
  own((tx) =>
    annotateReference(
      tx,
      referenceId,
      tia.personId,
      { field: 'likes', value: 'Saved during completion' },
      allowed,
    ),
  );

async function twoClientWaiters(): Promise<void> {
  for (let attempt = 0; attempt < 500; attempt += 1) {
    // oxlint-disable-next-line no-await-in-loop -- observe both writers before releasing the scanner
    const [row] = await harness.world.db.admin.execute<{ waiting: number }>(
      `select count(*)::int as waiting from pg_stat_activity
        where datname = current_database() and wait_event_type = 'Lock'
          and strpos(query, 'public.clients') > 0`,
    );
    if (row?.waiting === 2) return;
    // oxlint-disable-next-line no-await-in-loop -- bounded database lock observation
    await delay(10);
  }
  throw new Error('The completion and annotation did not both wait on the client');
}

test('a start replay waiting on the client signs nothing after its grant is revoked', async () => {
  const clientId = await referenceClient();
  const upload = await start(clientId);
  const { world } = harness;
  const held = await holdClient(world.db.appUrl, world.alpha, clientId);
  const before = MEDIA_STORE.calls.length;
  const replay = as('/reference/upload_start', upload.body, tiaToken);
  try {
    await waitingOn(world.db.admin, 'transactionid', 'public.clients');
    await world.db.admin.execute(
      `update public.grants set revoked_at = greatest(now(), granted_at)
      where business_id = $1 and subject_kind = 'person' and subject_id = $2
        and scope_id = $3 and collection = 'questionnaire'`,
      [world.alpha, tia.personId, clientId],
    );
  } finally {
    await held.letGo();
  }
  const answer = await replay;
  expect(answer.code).toBe('SCOPE_NOT_GRANTED');
  expect(answer.text).not.toContain('X-Amz');
  expect(MEDIA_STORE.calls.length).toBe(before);
});

test('two concurrent completes seal once and an annotation waiting during the scan survives', async () => {
  const clientId = await referenceClient();
  const upload = await start(clientId);
  send(upload.detail);
  const scanning = gate();
  const finish = gate();
  const before = MEDIA_STORE.calls.filter((name) => name === 'complete').length;
  const first = own((tx) =>
    completeReferenceUpload(
      tx,
      upload.referenceId,
      tia.personId,
      MEDIA_STORE,
      {
        engine: 'paused-test-scanner',
        async scan(chunks) {
          scanning.release();
          await finish.promise;
          return await PASS_SCAN.scan(chunks);
        },
      },
      allowed,
    ),
  );
  let second: ReturnType<typeof completeOwn> | undefined;
  let note: ReturnType<typeof annotateOwn> | undefined;
  try {
    await scanning.promise;
    second = completeOwn(upload.referenceId);
    await waitingOn(harness.world.db.admin, 'transactionid', 'public.clients');
    note = annotateOwn(upload.referenceId);
    await twoClientWaiters();
  } finally {
    finish.release();
    await Promise.allSettled([first, second, note]);
  }
  expect(await first).toEqual({ referenceId: upload.referenceId, status: 'ready' });
  expect(await second).toEqual(await first);
  expect(await note).toEqual({ changed: true });
  expect(MEDIA_STORE.calls.filter((name) => name === 'complete').length).toBe(before + 1);
  expect((await rows(clientId))[0]).toMatchObject({
    status: 'ready',
    likes: 'Saved during completion',
  });
});

test('a submission waiting for a starting upload sees its pending reference and refuses', async () => {
  const clientId = await referenceClient();
  await fill(clientId, READY_AT, tia.actorId, 'Made-up race');
  const opened = gate();
  const finish = gate();
  const original = MEDIA_STORE.open.bind(MEDIA_STORE);
  const spy = vi.spyOn(MEDIA_STORE, 'open').mockImplementation(async (key) => {
    const answer = await original(key);
    opened.release();
    await finish.promise;
    return answer;
  });
  const upload = own((tx) =>
    startReferenceUpload(tx, clientId, tia, startBody(clientId), MEDIA_STORE, allowed),
  );
  let submitted: ReturnType<typeof submitVoiceQuestionnaire> | undefined;
  try {
    await opened.promise;
    submitted = own((tx) =>
      submitVoiceQuestionnaire(tx, { clientId, actorId: tia.actorId, operationId: randomUUID() }),
    );
    await waitingOn(harness.world.db.admin, 'transactionid', 'public.clients');
  } finally {
    finish.release();
    await Promise.allSettled([upload, submitted]);
    spy.mockRestore();
  }
  const made = await upload;
  const answer = await submitted;
  expect(made).not.toHaveProperty('refused');
  expect(answer?.ok).toBe(false);
  if (answer?.ok !== false || 'refused' in made) throw new Error('Expected pending reference');
  expect(answer.refusal.code).toBe('REFERENCES_PENDING');
  expect(answer.refusal.names).toEqual([made.referenceId]);
});
