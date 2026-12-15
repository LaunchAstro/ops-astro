// SPDX-License-Identifier: AGPL-3.0-only
// Actual provider bootstrap: v2.190.20 contains all 101 tenant migrations,
// through 20261208120000, matching LIVE-CATALOG-B for #3346.
import { randomBytes } from 'node:crypto';
import { type AdminConnection } from '../../packages/core-records/src/tenancy/database.ts';

const REALTIME =
  'supabase/realtime@sha256:c03efad6d4911c7e55aeeb295528371a627a3ae6be88a19144f3ed243650c6bc';

import { startService, until, type Docker } from './hosted-service-helpers.ts';
import { proveNetwork } from './hosted-network-proof.ts';

export interface HostedServices {
  prove(admin: AdminConnection, databaseUrl: string): Promise<void>;
}

export async function bootstrapRealtime(
  docker: Docker,
  name: string,
  password: string,
  label: string,
  asPlatform: (sql: string, refused?: string) => void,
): Promise<HostedServices> {
  const jwtSecret = randomBytes(32).toString('hex');
  const env = realtimeEnvironment(password, jwtSecret);
  asPlatform('create schema if not exists _realtime;');
  startService(docker, name, `${name}-realtime`, REALTIME, label, env);
  await until(
    () =>
      docker([
        'exec',
        name,
        'psql',
        '-X',
        '-U',
        'supabase_admin',
        '-d',
        'postgres',
        '-Atc',
        'select count(*)=101 and max(version)=20261208120000 from realtime.schema_migrations',
      ]).stdout.trim() === 't',
  );
  // Real provider grants, owners, routines, partitions and migrations are kept.
  // No hand-written catalogue shim or inserted migration marker substitutes for them.
  return {
    async prove(admin, databaseUrl) {
      await proveNetwork(docker, name, password, label, jwtSecret, asPlatform, admin, databaseUrl);
    },
  };
}

function realtimeEnvironment(password: string, jwtSecret: string): NodeJS.ProcessEnv {
  return {
    DB_HOST: '127.0.0.1',
    DB_PORT: '5432',
    DB_USER: 'supabase_admin',
    DB_PASSWORD: password,
    DB_NAME: 'postgres',
    DB_AFTER_CONNECT_QUERY: 'SET search_path TO _realtime',
    DB_ENC_KEY: randomBytes(8).toString('hex'),
    DB_ENC_KEY_GCM: randomBytes(16).toString('hex'),
    API_JWT_SECRET: jwtSecret,
    SECRET_KEY_BASE: randomBytes(48).toString('hex'),
    METRICS_JWT_SECRET: jwtSecret,
    ERL_AFLAGS: '-proto_dist inet_tcp',
    DNS_NODES: "''",
    APP_NAME: 'realtime',
    SEED_SELF_HOST: 'true',
    // Realtime chooses its tenant from the first host label; this loopback
    // fixture connects to 127.0.0.1 without changing machine DNS or hosts.
    SELF_HOST_TENANT_NAME: '127',
    RUN_JANITOR: 'true',
    PORT: '4000',
    RLIMIT_NOFILE: '10000',
  };
}
