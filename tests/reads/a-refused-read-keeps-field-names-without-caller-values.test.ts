// SPDX-License-Identifier: AGPL-3.0-only

import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { refuseCommand } from '../../packages/core-commands/src/commands/refusal.ts';
import { READ_CATALOGUE } from '../../packages/core-commands/src/reads/catalogue.ts';
import { runRead } from '../../packages/core-commands/src/reads/dispatch.ts';
import type { ReadRequest } from '../../packages/core-commands/src/reads/requests.ts';
import type { Session, TenantQuery } from '../../packages/core-records/src/index.ts';

const session = {
  businessId: randomUUID(),
  actorId: randomUUID(),
} as Session;

/** Record the real audit writer's insert; field metadata has no extra installed keys. */
function recording(): { readonly tx: TenantQuery; readonly inserted: (readonly unknown[])[] } {
  const inserted: (readonly unknown[])[] = [];
  const tx = {
    businessId: session.businessId,
    query: (text: string, parameters: readonly unknown[] = []) => {
      if (!text.includes('insert into audit_events')) return Promise.resolve([]);
      inserted.push(parameters);
      return Promise.resolve([{ id: randomUUID(), seq: '1', hash: '0'.repeat(64) }]);
    },
  } as unknown as TenantQuery;
  return { tx, inserted };
}

describe('a refused read keeps field names without caller values', () => {
  it.each(Object.keys(READ_CATALOGUE))(
    '%s drops claimed values before the audit insert',
    async (read) => {
      const { tx, inserted } = recording();
      const canary = `made-up-${randomUUID()}@example.invalid`;
      const request = { read, actorId: canary, createdAt: { note: canary } } as ReadRequest;
      const outcome = await runRead(tx, session, request);
      expect(outcome).toMatchObject({ code: 'FIELD_NOT_WRITABLE' });
      expect(inserted).toHaveLength(1);
      expect(inserted[0]?.[9]).toStrictEqual({ keys: ['actorId', 'createdAt'] });
      expect(JSON.stringify([inserted, outcome])).not.toContain(canary);
      expect(inserted[0]?.slice(2, 8)).toStrictEqual([
        session.actorId,
        read,
        null,
        'refused',
        'FIELD_NOT_WRITABLE',
        null,
      ]);
    },
  );
});

describe('a refused snapshot read keeps server facts and drops caller values', () => {
  it('also filters a previously served snapshot and retains its server-owned audit facts', async () => {
    const { tx, inserted } = recording();
    const subjectRecordId = randomUUID();
    const servedAt = new Date('2026-01-01T00:00:00Z');
    const attempted = {
      actorId: randomUUID(),
      observedMinor: 123,
      delegationId: randomUUID(),
      search: { text: 'Made-up private search', nested: ['Made-up person'] },
      keys: 'Made-up replacement keys',
    };
    const outcome = refuseCommand('FIELD_NOT_WRITABLE', Object.keys(attempted), []);
    expect(
      await runRead(
        tx,
        session,
        { read: 'task.read', taskId: subjectRecordId },
        {
          outcome,
          subjectRecordId,
          servedAt,
          attempted,
        },
      ),
    ).toBe(outcome);
    expect(inserted).toHaveLength(1);
    expect(inserted[0]?.[9]).toStrictEqual({ keys: Object.keys(attempted).toSorted() });
    expect(inserted[0]?.[7]).toBe(subjectRecordId);
    expect(inserted[0]?.[13]).toBe(servedAt);
  });

  it('keeps a refusal without attempted fields null', async () => {
    const { tx, inserted } = recording();
    await runRead(
      tx,
      session,
      { read: 'task.read', taskId: randomUUID() },
      {
        outcome: refuseCommand('NOT_FOUND', [], []),
        subjectRecordId: null,
      },
    );
    expect(inserted).toHaveLength(1);
    expect(inserted[0]?.[9]).toBeNull();
  });
});
