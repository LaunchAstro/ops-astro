// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: Lead creation is atomic and replayable; changing lifecycle retains the client and its facts; invalid lifecycle and absent write authority leave no client or field change.
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { serverUrl } from '../acceptance/world.ts';
import { harness, useClientsWorld } from '../authority/c32-clients-world.ts';
import { fieldOf, recordOf, stored } from './client-record-world.ts';

useClientsWorld();

function client(token = harness.world.ada.token): OperationsClient {
  return new OperationsClient({
    origin: 'http://local.test',
    businessKey: 'alpha',
    signedIn: true,
    fetch: async (input, init) => {
      const headers = new Headers(init?.headers);
      headers.set('authorization', `Bearer ${token}`);
      return await harness.world.api.fetch(new Request(String(input), { ...init, headers }));
    },
  });
}

describe.skipIf(serverUrl === undefined)('leads on the existing client record', () => {
  it('New lead creates a Lead once, and a lost answer replays the same record', async () => {
    const api = client();
    const operationId = randomUUID();
    const body = { name: `Lead Clinic ${randomUUID().slice(0, 6)}`, lifecycle: 'Lead' };
    const first = await api.mutate('client.create', body, { operationId });
    expect(first).toHaveProperty('ok', true);
    if (!('ok' in first)) throw new Error('Lead creation refused');
    const record = await recordOf(first.value.recordId);
    expect(fieldOf(record, 'lifecycle')?.value).toBe('Lead');
    expect(await api.mutate('client.create', body, { operationId })).toEqual(first);
  });

  it(
    'changing lifecycle to Active keeps the same client and every other fact',
    conversionKeepsFacts,
  );

  it(
    'a lifecycle field refusal rolls back the client inserted in that envelope',
    lifecycleRefusalRollsBack,
  );

  it.each(['Active', '', null, 42])(
    'a refused lifecycle %s leaves no client or field change',
    async (lifecycle) => {
      const before = await stored();
      const result = await client().mutate('client.create', {
        name: `Refused Clinic ${randomUUID().slice(0, 6)}`,
        lifecycle,
      });
      expect(result).toMatchObject({ refused: true, code: 'FIELD_VALUE_INVALID' });
      expect(await stored()).toEqual(before);
    },
  );

  it('a person without record write cannot create a lead', async () => {
    const before = await stored();
    const result = await client(harness.world.mia.token).mutate('client.create', {
      name: `Denied Clinic ${randomUUID().slice(0, 6)}`,
      lifecycle: 'Lead',
    });
    expect(result).toMatchObject({ refused: true, code: 'SCOPE_NOT_GRANTED' });
    expect(await stored()).toEqual(before);
  });
});

async function conversionKeepsFacts(): Promise<void> {
  const api = client();
  const made = await api.mutate('client.create', {
    name: `Converted Clinic ${randomUUID().slice(0, 6)}`,
    lifecycle: 'Lead',
  });
  expect(made).toHaveProperty('ok', true);
  if (!('ok' in made)) throw new Error('Lead creation refused');
  const record = await recordOf(made.value.recordId);
  const facts = { industry: 'Dental', package: 'Scale', source: 'Website enquiry' };
  expect(
    await api.mutate(
      'record.update',
      { recordId: record.recordId, fields: facts },
      {
        expectedRevision: record.revision,
      },
    ),
  ).toHaveProperty('ok', true);
  const before = await recordOf(record.recordId);
  expect(
    await api.mutate(
      'record.update',
      {
        recordId: record.recordId,
        fields: { lifecycle: 'Active' },
      },
      { expectedRevision: before.revision },
    ),
  ).toHaveProperty('ok', true);
  const after = await recordOf(record.recordId);
  expect(after.recordId).toBe(before.recordId);
  expect(after.name).toBe(before.name);
  expect(fieldOf(after, 'lifecycle')?.value).toBe('Active');
  expect(after.fields.filter((f) => f.key !== 'lifecycle').map((f) => [f.key, f.value])).toEqual(
    before.fields.filter((f) => f.key !== 'lifecycle').map((f) => [f.key, f.value]),
  );
}

async function lifecycleRefusalRollsBack(): Promise<void> {
  const { db, alpha } = harness.world;
  const [definition] = await db.admin.execute<{ readonly id: string }>(
    `select id from public.field_defs where business_id = $1 and key = 'lifecycle'`,
    [alpha],
  );
  if (definition === undefined) throw new Error('Fixture has no lifecycle field');
  await db.admin.execute('update public.field_defs set deactivated_at = now() where id = $1', [
    definition.id,
  ]);
  try {
    const before = await stored();
    const answer = await client().mutate('client.create', {
      name: `Blocked Field Clinic ${randomUUID().slice(0, 6)}`,
      lifecycle: 'Lead',
    });
    expect(answer).toMatchObject({ refused: true, code: 'FIELD_UNKNOWN' });
    expect(await stored()).toEqual(before);
  } finally {
    await db.admin.execute('update public.field_defs set deactivated_at = null where id = $1', [
      definition.id,
    ]);
  }
}
