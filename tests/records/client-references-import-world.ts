// SPDX-License-Identifier: AGPL-3.0-only
/* eslint-disable no-await-in-loop -- snapshot each table before moving to the next */
import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import type { ReferenceExportFile } from '../../apps/cli/reference-export.ts';
import type { Answer } from '../acceptance/world.ts';
import { as, detailOf, harness } from '../authority/c32-clients-world.ts';
import { PDF, scan, send } from './client-references-world.ts';
import { storedDigestOf } from '../../packages/core-records/src/review/storage.ts';

export function file(clientId: string): ReferenceExportFile {
  return {
    voiceReferenceId: randomUUID(),
    clientId,
    originalName: 'CANARY-import-name.pdf',
    type: 'application/pdf',
    byteCount: PDF.length,
    digest: storedDigestOf(PDF),
    uploadedAt: '2026-01-01T00:00:00Z',
    kind: 'writing',
    direction: 'partly',
    currentFit: 'dated',
    likes: 'CANARY-import-likes',
    dislikes: 'CANARY-import-dislikes',
    desiredChanges: 'CANARY-import-changes',
  };
}
export function prepare(
  clientId: string,
  files: readonly ReferenceExportFile[],
  apply = false,
  token?: string,
): Promise<Answer> {
  return as(
    '/reference/import',
    { operationId: randomUUID(), phase: 'prepare', clientId, files, apply },
    token,
  );
}
export function complete(clientId: string, voiceReferenceIds: readonly string[]): Promise<Answer> {
  return as('/reference/import', {
    operationId: randomUUID(),
    phase: 'complete',
    clientId,
    voiceReferenceIds,
    apply: true,
  });
}
/** The scanner's verdict on each copy that is waiting for one. */
export async function scanCopies(
  voiceReferenceIds: readonly string[],
  verdict: Parameters<typeof scan>[1] = 'clean',
): Promise<void> {
  const held = await harness.world.db.admin.execute<{ id: string }>(
    `select r.id from public.client_references r join public.client_reference_copies c
         on c.business_id = r.business_id and c.reference_id = r.id
      where c.voice_source_id = any($1::uuid[]) and r.status = 'waiting'`,
    [voiceReferenceIds],
  );
  // oxlint-disable-next-line no-await-in-loop -- one scan after another, as the scanner takes them
  for (const { id } of held) await scan(id, verdict);
}
/** A finish and then a clean verdict on each file: copied, as the ledger says it. */
export async function copied(
  clientId: string,
  voiceReferenceIds: readonly string[],
): Promise<Answer> {
  const answer = await complete(clientId, voiceReferenceIds);
  await scanCopies(voiceReferenceIds);
  return answer;
}
export async function upload(one: ReferenceExportFile): Promise<Record<string, unknown>> {
  const answer = await prepare(one.clientId, [one], true);
  expect(answer.status).toBe(200);
  expect(answer.code).toBe('ok');
  const [started] = detailOf(answer)['uploads'] as Record<string, unknown>[];
  expect(started).toBeDefined();
  send(started!, PDF);
  return started!;
}
export async function snapshot(): Promise<readonly unknown[]> {
  const { admin } = harness.world.db;
  const tables = await admin.execute<{ schemaname: string; tablename: string }>(
    "select schemaname, tablename from pg_tables where schemaname in ('public','ops') order by 1,2",
  );
  const hashes: unknown[] = [];
  for (const { schemaname, tablename } of tables) {
    if (!/^[a-z_][a-z0-9_]*$/u.test(tablename)) throw new Error('Unexpected test table');
    // oxlint-disable-next-line no-await-in-loop -- snapshot every table, including the operation and audit registries
    hashes.push([
      schemaname,
      tablename,
      await admin.execute(
        `select md5(coalesce(string_agg(row_to_json(t)::text, '' order by row_to_json(t)::text), '')) as digest from "${schemaname}"."${tablename}" t`,
      ),
    ]);
  }
  return hashes;
}
