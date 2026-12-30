// SPDX-License-Identifier: AGPL-3.0-only
//
// The practice run's sign-in service (`questionnaire-practice-stack.ts`): the pinned GoTrue the
// app signs in with, in a container of its own, and what takes a run's parts down again.

import type { ChildProcess } from 'node:child_process';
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

/** The longest one part may take to go before the next is tried. */
const STOP_WITHIN_MS = 45_000;

/** The longest one Docker call may take in the clean-up: it blocks, so no part's limit ends it. */
const REMOVE_WITHIN_MS = 30_000;

/**
 * What this run makes, taken down newest first. A part that will not go, or not in time, is named
 * and the rest still go. Once the run is stopping nothing more may start: a part added then is
 * stopped at once, and adding it throws.
 */
export class Started {
  readonly #parts: { readonly name: string; readonly stop: () => Promise<void> | void }[] = [];
  readonly #within: number;
  #stopping = false;

  constructor(within: number = STOP_WITHIN_MS) {
    this.#within = within;
  }

  add(name: string, stop: () => Promise<void> | void): void {
    if (this.#stopping) {
      void this.#end(stop).catch(() => null);
      throw new Error(`the run is stopping: ${name}`);
    }
    this.#parts.push({ name, stop });
  }

  async stop(): Promise<readonly string[]> {
    this.#stopping = true;
    const left: string[] = [];
    for (let part = this.#parts.pop(); part !== undefined; part = this.#parts.pop()) {
      try {
        // eslint-disable-next-line no-await-in-loop -- one at a time, newest first
        await this.#end(part.stop);
      } catch (error) {
        left.push(`${part.name}: ${String(error)}`);
      }
    }
    return left;
  }

  async #end(stop: () => Promise<void> | void): Promise<void> {
    const late = new AbortController();
    const limit = pause(this.#within, 'late', { signal: late.signal }).catch(() => 'stopped');
    try {
      if ((await Promise.race([stop(), limit])) === 'late') throw new Error('it took too long');
    } finally {
      late.abort();
    }
  }
}

function dockerWithin(within: number | undefined, args: readonly string[]): string {
  const done = run(DOCKER, args, {}, within);
  if (!done.ok) throw new Error(`docker ${args[0] ?? ''}: ${done.out.trim()}`);
  return done.out.trim();
}

const docker = (...args: readonly string[]): string => dockerWithin(undefined, args);

/** The containers or networks of exactly this name, by id. */
function namedSo(kind: 'container' | 'network', name: string, within: number): readonly string[] {
  const list =
    kind === 'container'
      ? ['ps', '-aq', '--no-trunc', '--filter', `name=^/${name}$`]
      : ['network', 'ls', '-q', '--no-trunc', '--filter', `name=^${name}$`];
  return dockerWithin(within, list)
    .split('\n')
    .filter((id) => id !== '');
}

/**
 * Remove what this run made under `name`, one that never started included, and see that it went.
 * The name is this run's alone: it holds a random part, and nothing had it when the run began.
 * The first Docker call that does not answer `within` its time throws, so the part is named as
 * not removed and the next one is tried.
 */
export function removeNamed(
  kind: 'container' | 'network',
  name: string,
  within: number = REMOVE_WITHIN_MS,
): void {
  const remove = kind === 'container' ? ['rm', '-f', '-v'] : ['network', 'rm'];
  for (const id of namedSo(kind, name, within)) dockerWithin(within, [...remove, id]);
  if (namedSo(kind, name, within).length > 0) throw new Error(`still there: ${name}`);
}

/** End one process this run started: asked first, then made to. */
export async function endProcess(child: ChildProcess, group = false, asked = 20): Promise<void> {
  const { pid } = child;
  const gone = (): boolean => child.exitCode !== null || child.signalCode !== null;
  if (pid === undefined || gone()) return;
  process.kill(group ? -pid : pid, 'SIGTERM');
  try {
    await until(gone, 'it stops when asked', asked);
  } catch {
    process.kill(group ? -pid : pid, 'SIGKILL');
    await until(gone, 'it stops when made to', 10);
  }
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
function besideDatabase(name: string, password: string, started: Started): string {
  const network = `${name}-net`;
  // Each is noted before it is made, so one that fails half way is still removed.
  started.add('network', () => {
    run(DOCKER, ['network', 'disconnect', '-f', network, `${name}-pg`], {}, REMOVE_WITHIN_MS);
    removeNamed('network', network);
  });
  docker('network', 'create', network);
  docker('network', 'connect', network, `${name}-pg`);
  const psql = [
    'exec',
    '-e',
    `PGPASSWORD=${password}`,
    `${name}-pg`,
    'psql',
    '-v',
    'ON_ERROR_STOP=1',
  ];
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
  readonly password: string;
  readonly port: string;
  readonly web: string;
  readonly started: Started;
}): Promise<SignInService> {
  const { name, password, started } = options;
  const network = besideDatabase(name, password, started);
  const issuer = `http://127.0.0.1:${options.port}`;
  const keys = (await generateSigningKeys()) as readonly JsonWebKey[];
  const settings = settingsFor(
    issuer,
    `postgres://postgres:${password}@${name}-pg:5432`,
    options.web,
    keys,
  );
  started.add('sign-in container', () => removeNamed('container', `${name}-auth`));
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
  );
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
