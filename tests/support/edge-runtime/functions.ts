// SPDX-License-Identifier: AGPL-3.0-only
//
// Each function this repository builds for Supabase: its built file, made-up
// settings it starts with, and requests with the answers it owes them. A new
// `scripts/build-*.mjs` that prepares a function needs its row here, and the
// case without Docker says so by name.

import { execFileSync } from 'node:child_process';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

export type Settings = Readonly<Record<string, string>>;

const ROOT = resolve(import.meta.dirname, '../../..');
const secret = (): string => randomBytes(32).toString('base64url');

/** Every function a build script prepares, by its name at Supabase, with that script. */
export const builders: ReadonlyMap<string, string> = new Map(
  readdirSync(join(ROOT, 'scripts'))
    .filter((script) => /^build-[a-z-]+\.mjs$/u.test(script))
    .flatMap((script): [string, string][] => {
      const text = readFileSync(join(ROOT, 'scripts', script), 'utf8');
      const name = /supabase\/functions\/([a-z-]+)/u.exec(text)?.[1];
      return name === undefined ? [] : [[name, script]];
    }),
);

export interface BuiltFunction {
  readonly file: string;
  readonly code: string;
  remove(): void;
}

/** The one file `name`'s own script makes, in a folder of its own. */
export function buildFunction(name: string): BuiltFunction {
  const folder = mkdtempSync(join(tmpdir(), `${name}-`));
  const remove = (): void => rmSync(folder, { recursive: true, force: true });
  try {
    const script = builders.get(name);
    if (script === undefined) throw new Error(`no script builds ${name}`);
    execFileSync(process.execPath, [`scripts/${script}`, folder], { cwd: ROOT, stdio: 'pipe' });
    const file = join(folder, 'supabase/functions', name, 'index.js');
    return { file, code: readFileSync(file, 'utf8'), remove };
  } catch (error) {
    remove();
    throw error;
  }
}

export interface Request {
  readonly path: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body: string;
}

export interface Case {
  readonly what: string;
  readonly request: Request;
  readonly status: number;
}

export interface HostedFunction {
  /** A start's settings, with no database behind them until a suite gives one. */
  readonly settings: Settings;
  /** The caller's secret refused, then one answer or more past it that asks no database. */
  readonly cases: readonly [refused: Case, ...answered: readonly Case[]];
  /** What it owes when its database cannot be reached, for one that has a database. */
  readonly unreachable?: Case;
}

/** The project address a function is given: the stand-in, over HTTPS. */
export const PROJECT_URL = 'https://localhost:9443';
const NO_DATABASE = 'postgres://name:pass@localhost:1/none?sslmode=require';
const bearer = (value: string) => ({ authorization: `Bearer ${value}` });

const AUTH_ADMIN_SECRET = secret();
const MAIL_TRIGGER_SECRET = secret();
/** Nobody's address. The mail function starts only with names on the installation's own domains. */
const madeUpAt = (domain: string): string => `made-up@${domain}`;
export const MAIL_FROM: string = madeUpAt('send.agencyastro.com');
const hookKey = randomBytes(32);

export const adminJob = (job: Readonly<Record<string, string>>): Request => ({
  path: '/auth-admin',
  headers: bearer(AUTH_ADMIN_SECRET),
  body: JSON.stringify(job),
});

const authAdmin = (what: string, status: number, body: string, key = AUTH_ADMIN_SECRET): Case => ({
  what,
  status,
  request: { path: '/auth-admin', headers: bearer(key), body },
});

/** A password job in the exact shape the function admits, for a row a suite has or has not made. */
export const passwordJob = (row: Partial<Record<string, string>> = {}): Record<string, string> => ({
  job: 'password',
  business: randomUUID(),
  id: randomUUID(),
  token: secret(),
  password: secret(),
  ...row,
});

/** The mail provider's signed notice of one delivery, as its webhook sends it. */
export function mailNotice(from: string, key: Buffer = hookKey): Request {
  const body = JSON.stringify({
    type: 'email.delivered',
    created_at: new Date().toISOString(),
    data: { email_id: randomUUID(), from },
  });
  const [id, timestamp] = [`msg_${randomUUID()}`, Math.floor(Date.now() / 1000).toString()];
  const signed = createHmac('sha256', key).update(`${id}.${timestamp}.${body}`).digest('base64');
  const headers = {
    'svix-id': id,
    'svix-timestamp': timestamp,
    'svix-signature': `v1,${signed}`,
  };
  return { path: '/ops-mail/events', headers, body };
}

/** The minute's call. */
export const mailTick = (): Request => ({
  path: '/ops-mail/tick',
  headers: bearer(MAIL_TRIGGER_SECRET),
  body: '{}',
});

const GATE_SCANNER_SECRET = secret();
const signRead = (key: string): Request => ({
  path: '/media-gate',
  headers: bearer(key),
  body: JSON.stringify({
    op: 'sign_read',
    operands: { key: [1, 2, 3, 4].map(() => randomUUID()).join('/'), lifeSeconds: 300 },
    budgetMs: 1000,
  }),
});

export const hostedFunctions: Readonly<Record<string, HostedFunction>> = {
  'auth-admin': {
    settings: {
      SUPABASE_URL: PROJECT_URL,
      SUPABASE_SERVICE_ROLE_KEY: secret(),
      AUTH_ADMIN_DATABASE_URL: NO_DATABASE,
      AUTH_ADMIN_SECRET,
    },
    cases: [
      authAdmin('refuses a wrong secret', 401, '{}', secret()),
      authAdmin('reads a body to its end and refuses its shape', 400, '{}'),
      authAdmin('refuses a body past its limit', 413, ' '.repeat(1025)),
    ],
    unreachable: authAdmin('keeps a job for later', 503, JSON.stringify(passwordJob())),
  },
  'ops-mail': {
    settings: {
      DATABASE_MAIL_URL: NO_DATABASE,
      MAIL_DATABASE_LOOKUP_URL: NO_DATABASE,
      MAIL_BUSINESS_KEYS: 'made-up',
      RESEND_API_KEY: 'made-up',
      MAIL_PAYLOAD_KEY: secret(),
      MAIL_TRIGGER_SECRET,
      MAIL_WEBHOOK_SECRET: `whsec_${hookKey.toString('base64')}`,
      MAIL_DOMAIN_ID: randomUUID(),
      MAIL_FROM,
      MAIL_REPLY_TO: madeUpAt('agencyastro.com'),
      MAIL_APP_ORIGIN: 'https://ops.agencyastro.com',
      MAIL_OWNER_TEST_TO: madeUpAt('agencyastro.com'),
    },
    cases: [
      {
        what: 'refuses a notice under another key',
        status: 401,
        request: mailNotice(MAIL_FROM, randomBytes(32)),
      },
      {
        what: 'takes a signed notice of another product’s mail',
        status: 204,
        request: mailNotice('elsewhere@example.test'),
      },
    ],
    unreachable: { what: 'keeps a tick for later', status: 503, request: mailTick() },
  },
  // Its script arrives with #4003, and its cases run from then on.
  'media-gate': {
    settings: {
      MEDIA_R2_KEY_ID: randomBytes(16).toString('hex'),
      MEDIA_R2_SECRET: secret(),
      MEDIA_R2_ORIGIN: 'https://store.example.test',
      MEDIA_R2_BUCKET: 'made-up',
      MEDIA_GATE_API_SECRET: secret(),
      MEDIA_GATE_SCANNER_SECRET: GATE_SCANNER_SECRET,
    },
    cases: [
      { what: 'refuses a wrong secret', status: 401, request: signRead(secret()) },
      { what: 'signs one read', status: 200, request: signRead(GATE_SCANNER_SECRET) },
    ],
  },
};
