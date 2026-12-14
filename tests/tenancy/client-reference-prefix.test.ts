// SPDX-License-Identifier: AGPL-3.0-only
import { expect, it } from 'vitest';
import { clientReferencePrefixJson } from './restricted-calls-client-references.ts';

it('keeps non-reference prefix rows identical apart from the existing generated identity', () => {
  const business = '11111111-1111-4111-8111-111111111111';
  const seeds = [
    {},
    { id: 'replaced', business_id: 'replaced', name: 'Made-up row', enabled: false },
    { client_id: 'client', object_key: 'unchanged', data: { value: null }, count: 3 },
  ];
  for (const seed of seeds) {
    const actual = clientReferencePrefixJson('public.records', seed, business);
    const { id } = JSON.parse(actual) as { id: string };
    expect(id).toMatch(/^[0-9a-f-]{36}$/u);
    expect(actual).toBe(JSON.stringify({ ...seed, business_id: business, id }));
  }
});

it('binds only a reference prefix key to its generated business, client, row and object ids', () => {
  const business = '11111111-1111-4111-8111-111111111111';
  const seed = { client_id: 'client', object_id: 'object', object_key: 'replaced', likes: 'Kept' };
  const actual = JSON.parse(
    clientReferencePrefixJson('public.client_references', seed, business),
  ) as Record<string, unknown>;
  expect(actual['object_key']).toBe(
    [business, seed.client_id, actual['id'], seed.object_id].join('/'),
  );
  expect(actual['likes']).toBe('Kept');
});
