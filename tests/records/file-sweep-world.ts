// SPDX-License-Identifier: AGPL-3.0-only
//
// #4004: the files, people and readings the file sweep's cases share.

import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import {
  TOLD_STUCK,
  TOLD_WAITING,
  sweepFiles,
  withReferenceStore,
  type FileSweep,
} from '../../packages/core-commands/src/index.ts';
import type { CommandResult } from '../../packages/core-commands/src/commands/register-store.ts';
import { isCommandRefusal } from '../../packages/core-commands/src/commands/refusal.ts';
import {
  tryAdvisoryLock,
  type AdminConnection,
  type BusinessId,
} from '../../packages/core-records/src/index.ts';
import {
  QUOTAS,
  createQuotaGate,
  withQuotaScope,
} from '../../packages/core-records/src/identity/quota.ts';
import { MEDIA_STORE } from '../acceptance/media-envelope.ts';
import { createClient, harness } from '../authority/c32-clients-world.ts';
import { enrol, grantTo, type Member } from '../commands/fixture.ts';
import { landScan, type Refusal } from '../support/file-scans.ts';
import { hold } from '../support/lock-waits.ts';
import { sendOwn } from './brand-voice-submit-racers.ts';
import { PDF, startBody } from './client-references-world.ts';

export const NOTHING: FileSweep = {
  audited: 0,
  objectsRemoved: 0,
  removalsFinished: 0,
  stuck: 0,
  waiting: 0,
};
export const admin = (): AdminConnection => harness.world.db.admin;
export const alpha = (): BusinessId => harness.world.alpha;
const sweepOver = async (store?: typeof MEDIA_STORE): Promise<FileSweep> =>
  await sweepFiles(harness.world.db.app, alpha(), store);
export const sweep = async (): Promise<FileSweep> => await sweepOver(MEDIA_STORE);
/** A sweep where the deployment has no store. */
export const sweepWithoutStore = async (): Promise<FileSweep> => await sweepOver();

/** A sweep as the hosted pass runs it: every transaction must be over by `deadline`. */
export async function sweepUntil(deadline: number): Promise<FileSweep> {
  const { app } = harness.world.db;
  const database: typeof app = {
    ...app,
    withBusiness: async (businessId, run, options) =>
      await app.withBusiness(businessId, run, { ...options, deadline }),
  };
  return await sweepFiles(database, alpha(), MEDIA_STORE);
}

/** `who`'s command with room for `person` starts of theirs, over the store stand-in. */
export async function send(
  who: Member,
  body: Readonly<Record<string, unknown>>,
  person = 1000,
): Promise<CommandResult> {
  const { mediaUploads } = QUOTAS;
  if (mediaUploads === undefined) throw new Error('no upload limits to test');
  const quota = createQuotaGate({
    limits: { ...QUOTAS, mediaUploads: { ...mediaUploads, person } },
  });
  return await withQuotaScope(
    quota,
    async () =>
      await withReferenceStore(
        MEDIA_STORE,
        async () => await sendOwn(harness.world.db.appUrl, alpha(), who, body),
      ),
  );
}

export const codeOf = (result: CommandResult): string =>
  isCommandRefusal(result) ? result.code : 'applied';

export interface Uploaded {
  readonly id: string;
  readonly key: string;
  readonly clientId: string;
  readonly who: Member;
}

/** A fresh person's file at a fresh client: whole at the store, and waiting for its scan. */
export async function waitingFile(): Promise<Uploaded> {
  // No two clients of a business share a name.
  const clientId = await createClient(`Swept files ${randomUUID().slice(0, 8)}`);
  const who = await enrol(harness.world.db.app, alpha(), `Swept ${randomUUID().slice(0, 6)}`);
  await harness.world.db.app.withBusiness(alpha(), async (tx) => {
    const at = { kind: 'party', id: clientId } as const;
    await grantTo(tx, who, 'write', at, false, 'questionnaire');
    await grantTo(tx, who, 'manage', at, false, 'questionnaire');
  });
  const started = await send(who, { command: 'reference.upload_start', ...startBody(clientId) });
  if (isCommandRefusal(started)) throw new Error(`refused ${started.code}`);
  const id = String(started.detail['referenceId']);
  const [row] = await harness.world.db.app.withBusiness(alpha(), async (tx) => {
    return await tx.query<{ readonly object_key: string }>(
      `update public.client_references set status = 'waiting'
        where business_id = $1 and id = $2 returning object_key`,
      [alpha(), id],
    );
  });
  if (row === undefined) throw new Error('no reference to wait');
  MEDIA_STORE.objects.set(row.object_key, PDF);
  return { id, key: row.object_key, clientId, who };
}

export async function refusedFile(reason: Refusal): Promise<Uploaded> {
  const file = await waitingFile();
  await landScan(admin(), alpha(), file.id, reason);
  return file;
}

export async function readyFile(): Promise<Uploaded> {
  const file = await waitingFile();
  await landScan(admin(), alpha(), file.id);
  return file;
}

/** The reference's entries in the chain, in order: what was written, and by which kind of actor. */
export const entries = async (id: string): Promise<readonly string[]> =>
  (
    await admin().execute<{ readonly entry: string }>(
      `select a.command || ' by ' || w.kind as entry from public.audit_events a
         join public.actors w on w.business_id = a.business_id and w.id = a.actor_id
        where a.business_id = $1 and a.subject_record_id = $2 order by a.seq`,
      [alpha(), id],
    )
  ).map((row) => row.entry);

export const statusOf = async (id: string): Promise<string | undefined> =>
  (
    await admin().execute<{ readonly status: string }>(
      'select status from public.client_references where id = $1',
      [id],
    )
  )[0]?.status;

export const removalOf = (
  file: Uploaded,
): { command: string; operationId: string; referenceId: string } => ({
  command: 'reference.remove',
  operationId: randomUUID(),
  referenceId: file.id,
});

/** As long ago as `age`, so a sweep takes the removal for a stopped one. */
export const stoppedFor = async (id: string, age = '10 minutes'): Promise<unknown> =>
  await admin().execute(
    'update public.client_references set updated_at = clock_timestamp() - $2::interval where id = $1',
    [id, age],
  );

/** Runs `work` while no audit entry of which `entry` is true can be written. */
export async function dyingWhen(entry: string, work: () => Promise<unknown>): Promise<void> {
  await admin().execute(`create function public.file_sweep_dies() returns trigger
    language plpgsql as $$ begin raise exception 'FILE_SWEEP_DIED'; end $$`);
  try {
    await admin().execute(`create trigger file_sweep_dies before insert on public.audit_events
      for each row when (${entry}) execute function public.file_sweep_dies()`);
    await work();
  } finally {
    await admin().execute('drop function public.file_sweep_dies() cascade');
  }
}

/** Runs `work` while the end of this removal cannot be written, as if its process had died there. */
export async function dyingAt(operationId: string, work: () => Promise<unknown>): Promise<void> {
  if (!/^[0-9a-f-]{36}$/u.test(operationId)) throw new Error('needs a generated operation id');
  await dyingWhen(
    `new.operation_id = '${operationId}' and new.command = 'reference.remove'
        and new.outcome = 'applied'`,
    work,
  );
}

interface Receipt {
  readonly operation_id: string;
  readonly outcome: string;
}
/** The register's rows for removals this person asked for: identity and outcome. */
export const receipts = async (who: Member): Promise<readonly Receipt[]> =>
  await admin().execute<Receipt>(
    `select operation_id, outcome from public.operations
      where business_id = $1 and actor_id = $2 and command = 'reference.remove'
      order by created_at, operation_id`,
    [alpha(), who.actorId],
  );

/** The chain read by one operation identity: what was done under it, and by which kind of actor. */
export const under = async (operationId: string): Promise<readonly string[]> =>
  (
    await admin().execute<{ readonly entry: string }>(
      `select a.command || ' ' || a.outcome || ' by ' || w.kind as entry
         from public.audit_events a
         join public.actors w on w.business_id = a.business_id and w.id = a.actor_id
        where a.business_id = $1 and a.operation_id = $2 order by a.seq`,
      [alpha(), operationId],
    )
  ).map((row) => row.entry);

/** The signals waiting for the operator, whole but for their time, and the worker's marks of them. */
export async function tellings(
  kind = 'stored-file-stuck',
  command: string = TOLD_STUCK,
): Promise<{ signals: readonly unknown[]; entries: readonly string[] }> {
  const signals = await admin().execute(
    `select kind, scope, weight, event from ops.api_events
      where kind = $1 order by id`,
    [kind],
  );
  const marks = await admin().execute<{ readonly entry: string }>(
    `select w.kind || case when a.subject_record_id is null then ', no subject' else '' end as entry
       from public.audit_events a
       join public.actors w on w.business_id = a.business_id and w.id = a.actor_id
      where a.business_id = $1 and a.command = $2
        and a.occurred_at > clock_timestamp() - interval '5 days' order by a.seq`,
    [alpha(), command],
  );
  return { signals, entries: marks.map((row) => row.entry) };
}

/** Runs `work` while another pass, on a connection of its own, is about to tell of this kind. */
export async function whileAnotherTells(kind: string, work: () => Promise<void>): Promise<void> {
  let first = false;
  const held = await hold(harness.world.db.appUrl, alpha(), async (tx) => {
    first = await tryAdvisoryLock(tx, `file-sweep:${kind}:${alpha().toLowerCase()}`);
  });
  try {
    expect(first).toBe(true);
    await work();
  } finally {
    await held.letGo();
  }
}

/** The chain takes no change, so this throwaway database's owner lifts its guard to move time. */
export async function ageTellings(age: string): Promise<void> {
  await admin().execute('alter table public.audit_events disable trigger user');
  try {
    await admin().execute(
      `update public.audit_events set occurred_at = occurred_at - $3::interval
        where business_id = $1 and command = any($2::text[])`,
      [alpha(), [TOLD_STUCK, TOLD_WAITING], age],
    );
  } finally {
    await admin().execute('alter table public.audit_events enable trigger user');
  }
}

/** Another case of this file may have told already today: its marks go out of `tellings`' sight. */
export async function forgetTellings(): Promise<void> {
  await ageTellings('10 days');
  await admin().execute(`delete from ops.api_events where kind like 'stored-file-%'`);
}

/** The scanner as last seen, and its signatures, so long ago; null for never. */
export const scannerSeen = async (
  seen: string | null,
  signatures: string | null,
): Promise<unknown> =>
  await admin().execute(
    `update ops.file_scanner set seen_at = clock_timestamp() - $1::interval,
            signatures_at = clock_timestamp() - $2::interval`,
    [seen, signatures],
  );
export const scannerSignals = async (): Promise<readonly string[]> =>
  (
    await admin().execute<{ readonly kind: string }>(
      `select kind from ops.api_events
        where kind like 'file-scanner-%' and scope = '' and event is null order by id`,
    )
  ).map((row) => row.kind);

/** The one start this person made still fills a limit of one. */
export async function expectStillCounted(file: Uploaded): Promise<void> {
  // Each start under an identity of its own: the register answers a refused one the same for good.
  const start = () => ({ command: 'reference.upload_start', ...startBody(file.clientId) });
  expect(codeOf(await send(file.who, start(), 1))).toBe('QUOTA_EXCEEDED');
  expect(codeOf(await send(file.who, start(), 2))).toBe('applied');
}
