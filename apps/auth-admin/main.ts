// SPDX-License-Identifier: AGPL-3.0-only
import { connect } from '../../packages/core-records/src/tenancy/database.ts';
import { createGoTrueLogins } from '../api/auth/logins.ts';
import { createAuthAdminHandler } from './handler.ts';
import { providerPassword } from './password.ts';
import { runAuthAdmin } from './run.ts';

declare const Deno: {
  readonly env: { get(name: string): string | undefined };
  serve(handler: (request: Request) => Promise<Response>): unknown;
};

const required = (name: string): string => {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`${name} is not set.`);
  return value;
};
const project = new URL(required('SUPABASE_URL'));
if (
  project.protocol !== 'https:' ||
  project.username !== '' ||
  project.password !== '' ||
  project.pathname !== '/' ||
  project.search !== '' ||
  project.hash !== ''
) {
  throw new Error('SUPABASE_URL must be the HTTPS project origin.');
}
const issuer = new URL('/auth/v1', project).href;
const key = required('SUPABASE_SERVICE_ROLE_KEY');
// The application login, not Supabase's default owner URL. All jobs use the tenancy wrapper.
const databaseUrl = required('AUTH_ADMIN_DATABASE_URL');
let parsedDatabase: URL;
try {
  parsedDatabase = new URL(databaseUrl);
} catch {
  throw new Error('AUTH_ADMIN_DATABASE_URL is not a database URL.');
}
if (
  parsedDatabase.hostname !== '127.0.0.1' &&
  parsedDatabase.searchParams.get('sslmode') !== 'require'
) {
  throw new Error('AUTH_ADMIN_DATABASE_URL must require TLS.');
}
const database = connect(databaseUrl, {
  source: 'runtime',
  max: 2,
  idleSeconds: 20,
});
const provider = createGoTrueLogins({
  baseUrl: issuer,
  adminKey: async () => await Promise.resolve(key),
});
const setPassword = providerPassword(issuer, key);
Deno.serve(
  createAuthAdminHandler({
    secret: required('AUTH_ADMIN_SECRET'),
    run: async (request) => await runAuthAdmin({ database, provider, setPassword }, request),
  }),
);
