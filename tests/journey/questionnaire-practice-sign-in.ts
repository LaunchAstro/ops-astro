// SPDX-License-Identifier: AGPL-3.0-only
//
// The practice run's sign-in service (`questionnaire-practice-stack.ts`): the pinned GoTrue the
// app signs in with, in a container of its own, and what takes a run's parts down again.

import { randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import { setTimeout as pause } from 'node:timers/promises';
import { sign } from 'hono/jwt';
import { DOCKER, run } from '../../scripts/local/journey-stack.ts';
// @ts-expect-error -- existing local JavaScript tool has no declarations
import { generateSigningKeys } from '../../scripts/local/signing-key.mjs';
import { holdSecret } from './redact.ts';

/** The digest `scripts/local/auth-up.sh` and docs/supply-chain-pins.md name. */
export const AUTH_IMAGE =
  'public.ecr.aws/supabase/gotrue:v2.192.0@sha256:b252efb680be37d4a8bf77c210cf0439c19b63a4b51929233a65dd101d25bdab';

export interface SignIn {
  readonly email: string;
  readonly password: string;
}

/** What has been started, taken down newest first; a part that will not go is named. */
export class Started {
  readonly #parts: { readonly name: string; readonly stop: () => Promise<void> | void }[] = [];

  add(name: string, stop: () => Promise<void> | void): void {
    this.#parts.push({ name, stop });
  }

  async stop(): Promise<readonly string[]> {
    const left: string[] = [];
    for (let part = this.#parts.pop(); part !== undefined; part = this.#parts.pop()) {
      try {
        // eslint-disable-next-line no-await-in-loop -- one at a time, newest first
        await part.stop();
      } catch (error) {
        left.push(`${part.name}: ${String(error)}`);
      }
    }
    return left;
  }
}

const docker = (...args: readonly string[]): string => {
  const done = run(DOCKER, args);
  if (!done.ok) throw new Error(`docker ${args[0] ?? ''}: ${done.out.trim()}`);
  return done.out.trim();
};

/** The id Docker prints for what it made: the one line of 64 hex characters. */
function idIn(out: string): string {
  const id = /^[0-9a-f]{64}$/mu.exec(out)?.[0];
  if (id === undefined) throw new Error('docker gave no id');
  return id;
}

/** Remove a container this run made, by its id, and see that it went. */
export function removeContainer(id: string): void {
  docker('rm', '-f', '-v', id);
  if (run(DOCKER, ['inspect', '--type', 'container', id]).ok) throw new Error(`still there: ${id}`);
}

/**
 * A port of this machine nothing listens on as it is asked, as text. Not the served API helper's
 * own: loading that reads the database's address, which this run has not made yet.
 */
export async function sparePort(): Promise<string> {
  const probe = createServer();
  await new Promise<void>((done, fail) => {
    probe.once('error', fail);
    probe.listen(0, '127.0.0.1', done);
  });
  const address = probe.address();
  await new Promise((done) => {
    probe.close(done);
  });
  if (address === null || typeof address === 'string') throw new Error('no spare port');
  return String(address.port);
}

export async function until(
  check: () => Promise<boolean> | boolean,
  what: string,
  seconds: number,
): Promise<void> {
  const deadline = Date.now() + seconds * 1000;
  while (Date.now() < deadline) {
    // eslint-disable-next-line no-await-in-loop -- polling one thing
    if (await check()) return;
    // eslint-disable-next-line no-await-in-loop -- polling one thing
    await pause(250);
  }
  throw new Error(`not within ${String(seconds)} s: ${what}`);
}

export const answersOk = async (url: string): Promise<boolean> =>
  await fetch(url).then(
    (answer) => answer.ok,
    () => false,
  );

export interface SignInService {
  readonly issuer: string;
  /** The service's administrator key: made for this run, and gone with it. */
  readonly key: string;
  readonly makeUser: (id: string, who: SignIn) => Promise<void>;
}

/** The service's settings, as `scripts/local/auth-up.sh` gives them, for this run's own server. */
function settingsFor(
  issuer: string,
  server: string,
  web: string,
  keys: readonly JsonWebKey[],
): Readonly<Record<string, string>> {
  return {
    GOTRUE_API_HOST: '0.0.0.0',
    PORT: '9999',
    API_EXTERNAL_URL: issuer,
    GOTRUE_SITE_URL: web,
    GOTRUE_DB_DRIVER: 'postgres',
    GOTRUE_DB_NAMESPACE: 'auth',
    DATABASE_URL: `${server}/sign_in?sslmode=disable&search_path=auth`,
    GOTRUE_JWT_KEYS: JSON.stringify(keys),
    GOTRUE_JWT_SECRET: randomBytes(32).toString('hex'),
    GOTRUE_JWT_AUD: 'authenticated',
    GOTRUE_JWT_ISSUER: issuer,
    GOTRUE_JWT_DEFAULT_GROUP_NAME: 'authenticated',
    GOTRUE_JWT_ADMIN_ROLES: 'service_role',
    GOTRUE_JWT_EXP: '3600',
    GOTRUE_DISABLE_SIGNUP: 'false',
    GOTRUE_EXTERNAL_EMAIL_ENABLED: 'true',
    GOTRUE_MAILER_AUTOCONFIRM: 'true',
    GOTRUE_SMTP_HOST: '',
    GOTRUE_MFA_MAX_VERIFIED_FACTORS: '1',
    GOTRUE_LOG_LEVEL: 'error',
  };
}

/** A network the service reaches the database's container on, and a database of its own there. */
function besideDatabase(
  name: string,
  postgres: string,
  password: string,
  started: Started,
): string {
  const network = idIn(docker('network', 'create', `${name}-net`));
  started.add('network', () => void docker('network', 'rm', network));
  docker('network', 'connect', network, postgres);
  started.add('network link', () => void docker('network', 'disconnect', '-f', network, postgres));
  const psql = ['exec', '-e', `PGPASSWORD=${password}`, postgres, 'psql', '-v', 'ON_ERROR_STOP=1'];
  docker(...psql, '-q', '-U', 'postgres', '-d', 'journey', '-c', 'create database sign_in');
  docker(...psql, '-q', '-U', 'postgres', '-d', 'sign_in', '-c', 'create schema auth');
  return network;
}

/** The service's administrator key, for longer than a run takes and no more. */
async function adminKey(key: JsonWebKey): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const claims = { role: 'service_role', aud: 'authenticated', iat: now, exp: now + 7200 };
  return holdSecret(await sign({ ...claims, iss: 'questionnaire-practice-run' }, key, 'ES256'));
}

/** The pinned sign-in service in its own container, on a database of its own beside the app's. */
export async function startSignIn(options: {
  readonly name: string;
  readonly postgres: string;
  readonly password: string;
  readonly port: string;
  readonly web: string;
  readonly started: Started;
}): Promise<SignInService> {
  const { name, postgres, password, started } = options;
  const network = besideDatabase(name, postgres, password, started);
  const issuer = `http://127.0.0.1:${options.port}`;
  const keys = (await generateSigningKeys()) as readonly JsonWebKey[];
  const settings = settingsFor(
    issuer,
    `postgres://postgres:${password}@${name}-pg:5432`,
    options.web,
    keys,
  );
  const container = idIn(
    docker(
      'run',
      '--pull',
      'never',
      '-d',
      '--name',
      `${name}-auth`,
      '--network',
      network,
      '-p',
      `127.0.0.1:${options.port}:9999`,
      ...Object.entries(settings).flatMap(([key, value]) => ['-e', `${key}=${value}`]),
      AUTH_IMAGE,
    ),
  );
  started.add('sign-in container', () => removeContainer(container));
  await until(async () => await answersOk(`${issuer}/health`), 'the sign-in service answers', 60);
  const key = await adminKey(keys[0] as JsonWebKey);
  return {
    issuer,
    key,
    makeUser: async (id, who) => {
      const answer = await fetch(`${issuer}/admin/users`, {
        method: 'POST',
        headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
        body: JSON.stringify({ id, ...who, email_confirm: true }),
      });
      if (!answer.ok) throw new Error(`the sign-in service refused a user: ${answer.status}`);
    },
  };
}
