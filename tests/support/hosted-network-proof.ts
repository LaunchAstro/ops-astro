// SPDX-License-Identifier: AGPL-3.0-only
import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import {
  connectAsAdmin,
  type AdminConnection,
} from '../../packages/core-records/src/tenancy/database.ts';
import { startService, token, until, type Docker } from './hosted-service-helpers.ts';
import { refusedBroadcast } from './hosted-websocket-proof.ts';

const REST =
  'postgrest/postgrest@sha256:c7cd7e265a85b05248abf53f4473fcec7e327c282d0bd0cf60f1551996d09fcf';

export async function proveNetwork(
  docker: Docker,
  name: string,
  password: string,
  label: string,
  secret: string,
  asPlatform: (sql: string, refused?: string) => void,
  admin: AdminConnection,
  databaseUrl: string,
): Promise<void> {
  const business = randomUUID();
  const topic = `live:${business}:board`;
  const claims = {
    role: 'ops_astro_live_receiver',
    iss: 'ops-astro-live',
    aud: 'ops-live',
    ops_live: { b: business, t: [topic] },
  };
  const receiver = token(secret, claims);
  const service = token(secret, { role: 'service_role' });
  const port = (internal: string) =>
    docker(['port', name, internal]).stdout.trim().split(':').at(-1);
  const rt = `http://127.0.0.1:${port('4000/tcp')}`;
  await until(async () => {
    try {
      return (
        await fetch(`${rt}/api/tenants/127/health`, {
          headers: { Authorization: `Bearer ${service}` },
        })
      ).ok;
    } catch {
      return false;
    }
  });
  await proveNoLoginOrApiSwitch(asPlatform, databaseUrl, password);
  const base = await proveApiSchemas(docker, name, password, label, secret, port, asPlatform);
  // (d) join an admitted private topic, then attempt to broadcast on the real websocket.
  const before = await admin.execute('select count(*)::int as n from realtime.messages');
  await refusedBroadcast(rt, service, receiver, topic);
  expect(await admin.execute('select count(*)::int as n from realtime.messages')).toEqual(before);
  await proveRpcRefused(base, receiver, topic);
  expect(await admin.execute('select count(*)::int as n from realtime.messages')).toEqual(before);
}

async function proveNoLoginOrApiSwitch(
  asPlatform: (sql: string, refused?: string) => void,
  databaseUrl: string,
  password: string,
): Promise<void> {
  // (a) NOLOGIN is enforced over TCP, even with a known correct password.
  asPlatform(
    `alter role ops_astro_live_receiver password '${password}'; alter role authenticator password '${password}';`,
  );
  const url = new URL(databaseUrl);
  url.username = 'ops_astro_live_receiver';
  const login = connectAsAdmin(url.toString(), { source: 'harness' });
  try {
    await expect(login.execute('select 1')).rejects.toMatchObject({ code: '28000' });
  } finally {
    await login.close();
  }
  // (b) actual session authorization, then SET ROLE, not just a membership bit.
  asPlatform(
    'begin; set local session authorization authenticator; set local role ops_astro_live_receiver; rollback;',
    'permission denied to set role',
  );
}

async function proveApiSchemas(
  docker: Docker,
  name: string,
  password: string,
  label: string,
  secret: string,
  port: (internal: string) => string | undefined,
  asPlatform: (sql: string) => void,
): Promise<string> {
  // (c) LIVE-CATALOG-B-4: PGRST106 names exactly public, graphql_public.
  asPlatform('create schema if not exists graphql_public;');
  startService(docker, name, `${name}-rest`, REST, label, {
    PGRST_DB_URI: `postgres://authenticator:${password}@127.0.0.1:5432/postgres`,
    PGRST_JWT_SECRET: secret,
    PGRST_DB_SCHEMAS: 'public,graphql_public',
    PGRST_DB_ANON_ROLE: 'anon',
  });
  const base = `http://127.0.0.1:${port('3000/tcp')}`;
  await until(async () => {
    try {
      return (await fetch(base)).ok;
    } catch {
      return false;
    }
  });
  const exposed = await fetch(`${base}/messages?limit=0`, {
    headers: { 'Accept-Profile': 'realtime' },
  });
  expect(exposed.status).toBe(406);
  const schemaRefusal = (await exposed.json()) as { code: string; message: string; hint: string };
  expect(schemaRefusal).toMatchObject({ code: 'PGRST106', message: 'Invalid schema: realtime' });
  expect(JSON.stringify(schemaRefusal)).toContain('public, graphql_public');
  return base;
}

async function proveRpcRefused(base: string, receiver: string, topic: string): Promise<void> {
  // (e) the actual RPC route rejects the receiver token, including an explicit realtime profile.
  for (const profile of ['public', 'realtime']) {
    // oxlint-disable-next-line no-await-in-loop -- each request independently proves refusal
    const response = await fetch(`${base}/rpc/send`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${receiver}`,
        'Content-Type': 'application/json',
        'Content-Profile': profile,
      },
      body: JSON.stringify({ payload: { probe: true }, event: 'changed', topic, private: true }),
    });
    expect(response.status).toBeGreaterThanOrEqual(400);
    // oxlint-disable-next-line no-await-in-loop
    expect(await response.json()).toMatchObject({
      code: profile === 'realtime' ? 'PGRST106' : 'PGRST202',
    });
  }
  // An existing public RPC reaches role selection, which must still refuse
  // the receiver token. The missing public.send route above stops earlier.
  const roleRefusal = await fetch(`${base}/rpc/ops_live_may_receive`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${receiver}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ topic }),
  });
  expect(roleRefusal.status).toBeGreaterThanOrEqual(400);
  expect(await roleRefusal.json()).toMatchObject({ code: '42501' });
}
