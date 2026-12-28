// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: Real delegated questionnaire reads serialise client permission and agent provider revocation on separate PostgreSQL connections.

import { describe, expect, it } from 'vitest';
import { serverUrl, type Answer } from '../acceptance/world.ts';
import { harness, useClientsWorld } from '../authority/c32-clients-world.ts';
import { hold, waiterOf, type Held } from '../support/lock-wait-race.ts';
import {
  FORMS,
  admittedClient,
  deniedClient,
  permitClient,
  providerClient,
  readProviderClient,
  type Form,
  type ProviderClient,
} from './agent-client-provider-world.ts';

useClientsWorld();

type Withdrawal = 'permission' | 'binding' | 'provider';

/** Each writer owns a separate connection and commits only when the test releases it. */
async function withdraw(client: ProviderClient, kind: Withdrawal): Promise<Held> {
  const { db, alpha, agent } = harness.world;
  return await hold(db, async (execute) => {
    await execute("set local statement_timeout = '10s'");
    await execute("set local idle_in_transaction_session_timeout = '15s'");
    if (kind === 'permission') {
      await execute(
        "update public.clients set model_egress = false, model_providers = '{}'::text[] where business_id = $1 and id = $2",
        [alpha, client.clientId],
      );
    } else {
      await execute('select pg_advisory_xact_lock(hashtextextended($1, 0))', [
        `agent-model-binding:${alpha}:${agent.actorId.toLowerCase()}`,
      ]);
      await execute(
        `update public.agent_model_bindings set provider = $3, updated_at = clock_timestamp()
          where business_id = $1 and agent_actor_id = $2`,
        [alpha, agent.actorId, kind === 'provider' ? 'chatgpt' : null],
      );
    }
  });
}

/** Stop only at the content query, after the API has acquired its admission holds. */
async function contentReader(holder: Held): Promise<Held> {
  const { db } = harness.world;
  await waiterOf(db, holder);
  const rows = await db.admin.execute<{ readonly pid: number; readonly query: string }>(
    `select pid, query from pg_stat_activity
      where datname = current_database() and wait_event_type = 'Lock'
        and $1::int = any(pg_blocking_pids(pid))`,
    [holder.pid],
  );
  expect(rows).toHaveLength(1);
  const reader = rows[0];
  expect(reader?.query).toContain('live_record_links');
  if (reader === undefined) throw new Error('the content reader never reached its barrier');
  return { pid: reader.pid, letGo: async () => {} };
}

async function writerFirst(form: Form, kind: Withdrawal): Promise<void> {
  const client = await providerClient('Writer First');
  await permitClient(client.clientId, { providers: ['claude'] });
  admittedClient(await readProviderClient(client, form), form);
  const writer = await withdraw(client, kind);
  let reading: Promise<Answer> | undefined;
  try {
    reading = readProviderClient(client, form);
    await waiterOf(harness.world.db, writer);
  } finally {
    await writer.letGo();
  }
  if (reading === undefined) throw new Error('the reader never started');
  deniedClient(await reading, client.clientId);
  deniedClient(await readProviderClient(client, form), client.clientId);
}

async function readerFirst(form: Form, kind: Withdrawal): Promise<void> {
  const client = await providerClient('Reader First');
  await permitClient(client.clientId, { providers: ['claude'] });
  const { db } = harness.world;
  const content = await hold(db, async (execute) => {
    await execute("set local statement_timeout = '10s'");
    await execute("set local idle_in_transaction_session_timeout = '15s'");
    await execute('lock table public.record_links in access exclusive mode');
  });
  let reading: Promise<Answer> | undefined;
  let withdrawing: Promise<Held> | undefined;
  try {
    reading = readProviderClient(client, form);
    const reader = await contentReader(content);
    withdrawing = withdraw(client, kind);
    await waiterOf(db, reader);
  } finally {
    await content.letGo();
    const writer = await withdrawing;
    await writer?.letGo();
  }
  if (reading === undefined) throw new Error('the reader never started');
  admittedClient(await reading, form);
  deniedClient(await readProviderClient(client, form), client.clientId);
}

describe.skipIf(serverUrl === undefined)(
  'client admission and withdrawal on separate connections',
  () => {
    it.each(FORMS)('permission withdrawal before the %s read prevents disclosure', async (form) => {
      await writerFirst(form, 'permission');
    });

    it.each(FORMS)(
      'permission withdrawal waits for an admitted %s read to finish',
      async (form) => {
        await readerFirst(form, 'permission');
      },
    );

    it.each(FORMS)('binding revocation before the %s read prevents disclosure', async (form) => {
      await writerFirst(form, 'binding');
    });

    it.each(FORMS)('binding revocation waits for an admitted %s read to finish', async (form) => {
      await readerFirst(form, 'binding');
    });

    it.each(FORMS)('provider change before the %s read prevents disclosure', async (form) => {
      await writerFirst(form, 'provider');
    });

    it.each(FORMS)('provider change waits for an admitted %s read to finish', async (form) => {
      await readerFirst(form, 'provider');
    });
  },
);
