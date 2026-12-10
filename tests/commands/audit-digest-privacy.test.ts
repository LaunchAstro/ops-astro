// SPDX-License-Identifier: AGPL-3.0-only

import { randomBytes, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  writeAuditEvent,
  type AuditEvent,
} from '../../packages/core-commands/src/commands/audit.ts';
import { runRead } from '../../packages/core-commands/src/reads/dispatch.ts';
import { payloadDigest } from '../../packages/core-digest/src/index.ts';
import {
  credentialKeyring,
  handedCredentialKeys,
  withCredentialKeys,
} from '../../packages/core-records/src/authority/credential-keys.ts';
import type {
  CredentialKeysDecision,
  Session,
  TenantQuery,
} from '../../packages/core-records/src/index.ts';

const businessId = randomUUID();
const actorId = randomUUID();
const keys: CredentialKeysDecision = {
  ok: true,
  keys: credentialKeyring('audit-test', new Map([['audit-test', randomBytes(32)]])),
};
const otherKeys: CredentialKeysDecision = {
  ok: true,
  keys: credentialKeyring('audit-test', new Map([['audit-test', randomBytes(32)]])),
};
const missing: CredentialKeysDecision = { ok: false, problem: 'made-up keyring failure' };
const beforeSuite = handedCredentialKeys();
const body = { command: 'client_login.invite', email: 'ada@alpha.local', clientId: randomUUID() };
const event: AuditEvent = {
  actorId,
  command: body.command,
  outcome: 'applied',
  payloadDigest: payloadDigest(body),
};

function recording(owner = businessId) {
  const inserts: (readonly unknown[])[] = [];
  const tx = {
    businessId: owner,
    query: (sql: string, parameters: readonly unknown[] = []) => {
      if (!sql.includes('insert into audit_events')) return Promise.resolve([]);
      inserts.push(parameters);
      return Promise.resolve([{ id: randomUUID(), seq: '1', hash: '0'.repeat(64) }]);
    },
  } as unknown as TenantQuery;
  return { tx, inserts };
}

async function stored(
  value: AuditEvent = event,
  held: CredentialKeysDecision = keys,
  owner = businessId,
) {
  const { tx, inserts } = recording(owner);
  await withCredentialKeys(held, () => writeAuditEvent(tx, value));
  expect(inserts).toHaveLength(1);
  return inserts[0]?.[8];
}

// oxlint-disable-next-line max-lines-per-function -- one audit writer fixture across key scopes and failure outcomes
describe('audit digests protect guessed private values', () => {
  it('has no implicit keyring outside a handed scope', () => {
    expect(beforeSuite.ok).toBe(false);
  });

  it('keeps concurrent keyring scopes apart across asynchronous writes', async () => {
    const [left, right] = await Promise.all([
      withCredentialKeys(keys, async () => {
        await Promise.resolve();
        return await stored(event, handedCredentialKeys());
      }),
      withCredentialKeys(otherKeys, async () => {
        await Promise.resolve();
        return await stored(event, handedCredentialKeys());
      }),
    ]);
    expect(left).toBe(await stored(event, keys));
    expect(right).toBe(await stored(event, otherKeys));
    expect(left).not.toBe(right);
  });
  it.each(['client_login.invite', 'client.create', 'questionnaire.import', 'unknown.command'])(
    '%s cannot be confirmed by hashing a guessed body',
    async (command) => {
      const guessed = payloadDigest({ ...body, command });
      const digest = await stored({ ...event, command, payloadDigest: guessed });
      expect(digest).toMatch(/^[0-9a-f]{64}$/u);
      expect(digest).not.toBe(guessed);
    },
  );

  it('binds the server key, business, actor and command while remaining deterministic', async () => {
    const first = await stored();
    expect(await stored()).toBe(first);
    expect(await stored(event, otherKeys)).not.toBe(first);
    expect(await stored(event, keys, randomUUID())).not.toBe(first);
    expect(await stored({ ...event, actorId: randomUUID() })).not.toBe(first);
    expect(await stored({ ...event, command: 'client_login.resend' })).not.toBe(first);
    expect(
      await stored({
        ...event,
        payloadDigest: payloadDigest({ ...body, email: 'mia@alpha.local' }),
      }),
    ).not.toBe(first);
  });

  it('keys a refused read through the same audit writer', async () => {
    const { tx, inserts } = recording();
    const request = { read: 'task.read', actorId: 'ada@alpha.local' } as const;
    const session = { businessId, actorId } as Session;
    const result = await withCredentialKeys(keys, () => runRead(tx, session, request));
    expect(result).toMatchObject({ code: 'FIELD_NOT_WRITABLE' });
    expect(inserts).toHaveLength(1);
    expect(inserts[0]?.[8]).not.toBe(payloadDigest(request));
    expect(inserts[0]?.[9]).toEqual({ keys: ['actorId'] });
  });

  it.each(['applied', 'replayed'] as const)(
    'writes no %s event without a server key',
    async (outcome) => {
      const { tx, inserts } = recording();
      await expect(
        withCredentialKeys(missing, () => writeAuditEvent(tx, { ...event, outcome })),
      ).rejects.toThrow('audit keyring unavailable');
      expect(inserts).toEqual([]);
    },
  );

  it.each(['refused', 'failed'] as const)(
    'keeps a value-free %s event when the keyring is unavailable',
    async (outcome) => {
      expect(await stored({ ...event, outcome }, missing)).toBe('0'.repeat(64));
    },
  );
});
