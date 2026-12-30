// SPDX-License-Identifier: AGPL-3.0-only
import { expect } from 'vitest';
import { uploadedReference } from '../acceptance/reference-bodies.ts';
import type { Harness } from '../acceptance/role-case-harness.ts';
import { changed, fingerprint } from './s0-5-effect-diff.ts';

/**
 * The person-only import names a client, never a task. Reach both reference
 * tables, and by an upload finished at that client the scan its file waits for,
 * and prove all task rows, revisions and history stay unchanged, so an empty
 * task on that client can still change client.
 */
export async function clientImportKinds(
  harness: Harness,
  body: Record<string, unknown>,
): Promise<string[]> {
  const task = await harness.freshTask('s0-5 empty task beside imported client references');
  const placed = await harness.asPerson('task.set_party', {
    recordId: task.id,
    expectedRevision: task.revision,
    fields: { client: body['clientId'] },
  });
  expect(placed.code).toBe('ok');
  const admin = harness.world.db.admin;
  const [last] = await admin.execute<{ seq: string }>(
    'select coalesce(max(seq), 0)::text as seq from audit_events',
  );
  const before = await fingerprint(admin);
  expect((await harness.asPerson('reference.import', body)).code).toBe('ok');
  const referenceId = await uploadedReference(harness, String(body['clientId']));
  expect((await harness.asPerson('reference.upload_complete', { referenceId })).code).toBe('ok');
  const after = await fingerprint(admin);
  const written = changed(before, after);
  expect(written).toEqual(
    expect.arrayContaining(['client_references', 'client_reference_copies', 'file_scans']),
  );
  // Full row digests include each task's revision and catch creation or deletion too.
  expect(after.get('records')).toBe(before.get('records'));
  const events = await admin.execute(
    `select a.seq from audit_events a join records r on r.id = a.subject_record_id
      where a.seq > $1 and r.record_type_id = (select record_type_id from records where id = $2)`,
    [last!.seq, task.id],
  );
  expect(events).toEqual([]);
  const client = await harness.asPerson('client.create', { name: 's0-5 empty task destination' });
  expect(client.code).toBe('ok');
  expect(
    (
      await harness.asPerson('task.set_party', {
        recordId: task.id,
        expectedRevision: placed.body['revision'],
        fields: { client: (client.body['detail'] as Record<string, unknown>)['clientId'] },
      })
    ).code,
  ).toBe('ok');
  return written;
}
