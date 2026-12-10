// SPDX-License-Identifier: AGPL-3.0-only

import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { PREFIX } from '../../packages/core-wire/src/index.ts';
import { as, harness, outcome } from '../authority/c32-clients-world.ts';

export async function lookupCredential(): Promise<string> {
  const issued = await as('/credential/issue', {
    operationId: randomUUID(),
    scope: [
      { collection: 'record', action: 'read' },
      { collection: 'record', action: 'write' },
      { collection: 'docs', action: 'read' },
      { collection: 'docs', action: 'write' },
    ],
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    purpose: 'Read and maintain the permitted client record',
  });
  expect(outcome(issued)).toEqual({ status: 200, code: 'ok' });
  return String((issued.body['detail'] as Record<string, unknown>)['credential']);
}

export function agentClient(secret: string, businessKey = 'alpha'): OperationsClient {
  return new OperationsClient({
    origin: 'http://api.test',
    businessKey,
    signedIn: false,
    fetch: async (input, init) => {
      const request = new Request(input, init);
      const url = request.url.replace(PREFIX.person, PREFIX.agent);
      const headers = new Headers(request.headers);
      headers.set('authorization', `Bearer ${secret}`);
      return await harness.world.api.fetch(new Request(url, { ...init, headers }));
    },
  });
}

export async function markPermission(clientId: string, permitted: boolean): Promise<void> {
  await harness.world.db.admin.execute(
    `update public.clients set model_egress = $2,
      model_providers = case when $2 then array['replay']::text[] else array[]::text[] end
      where id = $1`,
    [clientId, permitted],
  );
}
