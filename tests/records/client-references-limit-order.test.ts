// SPDX-License-Identifier: AGPL-3.0-only
//
// #3187, with no database: the order a reference start asks its questions in, the words its limit
// refusals use, the commands whose lock waits are bounded, and that a start sent again signs
// nothing for an upload the store has lost. The counts themselves are proven on a real database in
// `client-references-limits.test.ts`.

import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { parse } from 'libpg-query';
import { uploadLimitRefusal } from '../../packages/core-commands/src/commands/media-refusals.ts';
import { boundReferenceLockWaits } from '../../packages/core-commands/src/commands/reference-lock-waits.ts';
import { QUOTAS, type MediaUploadLimits } from '../../packages/core-records/src/identity/quota.ts';
import { refuseCommand } from '../../packages/core-records/src/register.ts';
import { mediaUploadOver } from '../../packages/core-records/src/review/media-quota.ts';
import type { TenantQuery } from '../../packages/core-records/src/tenancy/database.ts';
import {
  renewReferenceParts,
  resumeReferenceUpload,
  startReferenceUpload,
} from '../../packages/core-records/src/voice/reference-uploads.ts';
import type {
  ReferenceJudge,
  ReferenceRow,
} from '../../packages/core-records/src/voice/references.ts';
import { mediaStoreDouble } from '../review/media-store-double.ts';

const OWNER = { personId: randomUUID(), actorId: randomUUID() };
const DECLARED = {
  originalName: 'made-up.pdf',
  type: 'application/pdf',
  byteCount: 10,
  digest: `sha256:${'0'.repeat(64)}`,
};
const NOTHING_USED = { actor: '0', person: '0', business: '0', bytes: '0' };

/** A transaction that answers a live client and `used`, and keeps each statement in order. */
function transaction(used: Readonly<Record<string, string>>) {
  const sent: string[] = [];
  const query = async (text: string): Promise<readonly unknown[]> => {
    sent.push(text);
    if (text.includes('from public.review_media_assets')) return await Promise.resolve([used]);
    if (text.includes('public.clients')) return await Promise.resolve([{ archived: false }]);
    return await Promise.resolve([]);
  };
  const tx = { businessId: randomUUID(), query } as unknown as TenantQuery;
  const at = (part: string): number => sent.findIndex((text) => text.includes(part));
  return { tx, sent, at };
}

const allowed = (): ReferenceJudge => vi.fn<ReferenceJudge>().mockResolvedValue(undefined as never);

it('judges the right, takes the business lock and counts, all before the row and the store', async () => {
  const { tx, sent, at } = transaction(NOTHING_USED);
  const store = mediaStoreDouble();
  const started = await startReferenceUpload(tx, randomUUID(), OWNER, DECLARED, store, allowed());
  expect(started).toMatchObject({ status: 'pending' });
  const count = at('from public.review_media_assets');
  expect(at('public.clients')).toBeLessThan(at('pg_advisory_xact_lock'));
  expect(at('pg_advisory_xact_lock')).toBeLessThan(count);
  expect(count).toBeLessThan(at('insert into public.client_references'));
  expect(store.calls[0]).toBe('open');
  // The whole count is one statement the server can parse.
  await expect(parse(sent[count] ?? '')).resolves.toMatchObject({ stmts: [{}] });
});

it.each([
  ['actor', { actor: '60', actor_left: '12.2' }, / for this credential; .* in 13 seconds\.$/u],
  ['person', { person: '60', person_left: '0.4' }, / for this person; .* in 1 seconds\.$/u],
  ['business', { business: '600', business_left: '77' }, /^[^0-9]+$/u],
  ['businessBytes', { bytes: String(200 * 1024 ** 3), bytes_left: '77' }, /^[^0-9]+$/u],
])('refuses past the %s limit before any row or store call', async (holder, used, words) => {
  const { tx, at } = transaction({ ...NOTHING_USED, ...used });
  const store = mediaStoreDouble();
  const refused = await startReferenceUpload(tx, randomUUID(), OWNER, DECLARED, store, allowed());
  expect(refused).toMatchObject({
    code: 'QUOTA_EXCEEDED',
    names: ['mediaUploads', holder],
    fixes: [expect.stringMatching(words)],
  });
  expect(at('insert into')).toBe(-1);
  expect(store.calls).toEqual([]);
});

it.each([
  ['actor', { actor: '60', actor_left: '12.2' }, / for this credential; .* 13 seconds\.$/u],
  ['person', { person: '60', person_left: '0.4' }, / for this person; .* 1 seconds\.$/u],
  ['business', { business: '600', business_left: '77' }, /^[^0-9]+$/u],
  ['businessBytes', { bytes: String(200 * 1024 ** 3), bytes_left: '77' }, /^[^0-9]+$/u],
])('review media past the %s limit: a wait only of its own', async (holder, used, words) => {
  const { tx, sent } = transaction({ ...NOTHING_USED, ...used });
  const limits = QUOTAS.mediaUploads as MediaUploadLimits;
  const over = await mediaUploadOver(tx, OWNER, 10, limits);
  if (over === undefined) throw new Error('the limit was not met');
  expect(uploadLimitRefusal(over)).toMatchObject({
    code: 'QUOTA_EXCEEDED',
    names: ['mediaUploads', holder],
    fixes: [expect.stringMatching(words)],
  });
  // A business's wait is never even read, so nothing can pass it on.
  expect(sent.join()).not.toMatch(/business_left|bytes_left/u);
});

it('a caller refused by its right is refused by that, and nothing is counted', async () => {
  const { tx, at } = transaction({ ...NOTHING_USED, person: '60' });
  const denied = refuseCommand('SCOPE_NOT_GRANTED', [], ['made up']);
  const judge = vi.fn<ReferenceJudge>().mockResolvedValue(denied);
  const store = mediaStoreDouble();
  expect(await startReferenceUpload(tx, randomUUID(), OWNER, DECLARED, store, judge)).toBe(denied);
  expect(at('from public.review_media_assets')).toBe(-1);
});

it('a start sent again signs the upload the store holds, and none it has lost', async () => {
  const store = mediaStoreDouble();
  const { uploadId } = await store.open('made/up/key');
  const row = {
    id: randomUUID(),
    status: 'pending',
    object_key: 'made/up/key',
    upload_id: uploadId,
    part_bytes: 4,
    declared_bytes: '10',
  } as unknown as ReferenceRow;
  expect(await renewReferenceParts(row, store)).toMatchObject({
    referenceId: row.id,
    status: 'pending',
    parts: [{ partNumber: 1 }, { partNumber: 2 }, { partNumber: 3 }],
  });
  await store.abort('made/up/key', uploadId);
  store.calls.length = 0;
  expect(await renewReferenceParts(row, store)).toMatchObject({ code: 'UPLOAD_GONE' });
  expect(await resumeReferenceUpload(row, store)).toMatchObject({ code: 'UPLOAD_GONE' });
  expect(store.calls).toEqual(['listParts', 'listParts']);
  vi.spyOn(store, 'listParts').mockResolvedValue({ refused: 'STORE_UNAVAILABLE' });
  expect(await renewReferenceParts(row, store)).toMatchObject({ code: 'STORE_REFUSED' });
});

it('bounds the lock waits of the reference upload commands alone, to this transaction', async () => {
  const query = vi.fn().mockResolvedValue([]);
  const tx = { businessId: randomUUID(), query } as unknown as TenantQuery;
  for (const command of ['reference.annotate', 'reference.remove', 'media.upload_start'])
    // oxlint-disable-next-line no-await-in-loop -- one command, then the next, against one mock
    await boundReferenceLockWaits(tx, command);
  expect(query).not.toHaveBeenCalled();
  for (const command of ['upload_start', 'upload_parts', 'upload_complete', 'import'])
    // oxlint-disable-next-line no-await-in-loop -- one command, then the next, against one mock
    await boundReferenceLockWaits(tx, `reference.${command}`);
  expect(query.mock.calls).toEqual(
    Array.from({ length: 4 }, () => [`select set_config('lock_timeout', $1, true)`, ['5000ms']]),
  );
});
