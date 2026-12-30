// SPDX-License-Identifier: AGPL-3.0-only
//
// The practice run's private copy (`questionnaire-practice-run.ts`): Postgres as the journey
// command starts it, the pinned sign-in service beside it, the real API server with mock mail
// and password setup on, and the web app. Everything listens on 127.0.0.1 and everything the
// copy holds is made up. Each part says how it is taken down as soon as it exists, so `stop`
// removes a copy that only half started: containers and the network by the id this run was given,
// processes by the group or handle this run made.

import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  startFakeEmailProvider,
  type FakeEmailProvider,
} from '../../packages/core-connectors/src/index.ts';
import {
  DOCKER,
  refusalsBeforeStarting,
  run,
  startPostgres,
} from '../../scripts/local/journey-stack.ts';
import type { World } from '../acceptance/world.ts';
import { fillPractice, type MadeUpBusiness } from './questionnaire-practice-fill.ts';
import {
  answersOk,
  AUTH_IMAGE,
  endProcess,
  removeNamed,
  startSignIn,
  until,
  type SignInService,
  type Started,
} from './questionnaire-practice-sign-in.ts';
import { dockerIsHere } from './questionnaire-practice-refusals.ts';
import { holdSecret } from './redact.ts';

const ROOT = resolve(import.meta.dirname, '../..');
export interface PrivateCopy extends MadeUpBusiness {
  readonly web: string;
  readonly mail: FakeEmailProvider;
  /** One pass of the endings loop, which makes the login an accepted invitation is owed. */
  readonly makeLogins: () => Promise<void>;
}

export interface Ports {
  readonly pg: string;
  readonly auth: string;
  readonly api: string;
  readonly web: string;
}

/**
 * Docker's own answer to where it runs: `DOCKER_HOST`, `DOCKER_CONTEXT` or the context chosen in
 * its settings. Kept for the rest of the run, so a context changed meanwhile moves nothing.
 */
export function dockerElsewhere(): string | undefined {
  const asked = run(DOCKER, ['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}']);
  const host = asked.out.trim();
  if (!asked.ok) return 'Docker does not say which machine it runs on';
  if (!dockerIsHere(host)) return 'Docker is set to a machine other than this one';
  process.env['DOCKER_HOST'] = host;
  return undefined;
}

/** Every reason not to start: the journey's own, and the sign-in image not on this machine. */
export async function refusalsFor(ports: Ports, name: string): Promise<readonly string[]> {
  const refusals = await refusalsBeforeStarting({ ...ports }, `${name}-pg`);
  if (!run(DOCKER, ['image', 'inspect', AUTH_IMAGE]).ok) {
    refusals.push(
      `the pinned sign-in image is not on this machine and this command never pulls: ${AUTH_IMAGE}`,
    );
  }
  return refusals;
}

/** The web app from this checkout, in a process group of its own, `/api` proxied to `api`. */
async function startWeb(web: string, api: string, started: Started): Promise<void> {
  const port = new URL(web).port;
  const vite = ['exec', 'vite', '--host', '127.0.0.1', '--port', port, '--strictPort'];
  const child = spawn('pnpm', ['--filter', '@launchastro/web', ...vite], {
    cwd: ROOT,
    env: {
      PATH: process.env['PATH'] ?? '',
      HOME: process.env['HOME'] ?? '',
      API_ORIGIN: api,
      WEB_PORT: port,
    },
    stdio: 'ignore',
    detached: true,
  });
  let gone = false;
  child.once('exit', () => {
    gone = true;
  });
  started.add('web app', async () => await endProcess(child, true));
  await until(
    async () => {
      if (gone) throw new Error('the web app stopped as it started');
      return await answersOk(`${web}/__identity`);
    },
    'the web app answers',
    60,
  );
}

/** The sending subdomain the mock's made-up check finds verified. */
const SENDING = 'send.example.test';

/** `node apps/endings/main.ts --once`: the loop's one pass, over this copy alone. */
async function endingsPass(env: Readonly<Record<string, string>>, started: Started): Promise<void> {
  const child = spawn(process.execPath, ['apps/endings/main.ts', '--once'], {
    cwd: ROOT,
    env: { PATH: process.env['PATH'] ?? '', ...env },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  started.add('endings pass', async () => await endProcess(child));
  let said = '';
  child.stderr.on('data', (chunk: Buffer) => {
    said += chunk.toString('utf8');
  });
  const code = await new Promise<number | null>((done) => {
    child.once('close', done);
  });
  if (code !== 0) throw new Error(`the endings pass ended ${String(code)}: ${said.trim()}`);
}

/** The API's mail and sign-in settings: mock mail, and password setup on with this run's key. */
function apiSettings(options: {
  readonly folder: string;
  readonly web: string;
  readonly mail: string;
  readonly signIn: SignInService;
  readonly database: string;
}): Readonly<Record<string, string>> {
  const { signIn } = options;
  const credentialsFile = join(options.folder, 'password-credentials.json');
  const held = { ref: 'auth_key', destination: 'auth', account: 'auth-1', kind: 'api_key' };
  const credentials = [{ ...held, header: 'authorization', value: signIn.key }];
  writeFileSync(credentialsFile, JSON.stringify(credentials), { mode: 0o600 });
  return {
    // Named, so the checkout's own local files cannot name another database to listen on.
    DATABASE_LISTEN_URL: options.database,
    GOTRUE_URL: signIn.issuer,
    SUPABASE_KEY_SET_URL: '',
    MAIL_DELIVERY: 'mock',
    MAIL_PROVIDER_ORIGIN: options.mail,
    MAIL_APP_ORIGIN: options.web,
    MAIL_FROM: `hello@${SENDING}`,
    PASSWORD_SET: 'on',
    PASSWORD_SET_CREDENTIALS_FILE: credentialsFile,
  };
}

/** The app's database in its container; answers its owner's address. */
async function startDatabase(
  name: string,
  port: string,
  password: string,
  started: Started,
): Promise<string> {
  const container = `${name}-pg`;
  const admin = `postgres://postgres:${password}@127.0.0.1:${port}/journey`;
  started.add('database container', () => removeNamed('container', container));
  const database = await startPostgres({ container, password, port, admin });
  if (!database.ok) throw new Error(`the database: ${database.detail}`);
  return admin;
}

/** What the endings loop needs to make a login: this copy's database and sign-in service. */
function loginSettings(
  world: World,
  admin: string,
  signIn: SignInService,
): Readonly<Record<string, string>> {
  const owner = new URL(admin);
  owner.pathname = `/${world.db.name}`;
  return {
    DATABASE_URL: world.db.appUrl,
    DATABASE_ADMIN_URL: owner.toString(),
    GOTRUE_URL: signIn.issuer,
    SUPABASE_SERVICE_KEY: signIn.key,
  };
}

interface CopyOptions {
  readonly name: string;
  readonly ports: Ports;
  readonly evidence: string;
  readonly started: Started;
}

/** A copy that runs, whatever walk it is for, and what that walk filled it with. */
export interface RunningCopy<Filled> {
  readonly web: string;
  readonly mail: FakeEmailProvider;
  readonly world: World;
  readonly signIn: SignInService;
  /** The database owner's address. */
  readonly admin: string;
  readonly filled: Filled;
}

/**
 * Build a copy and fill it before anybody opens it. What it starts goes into `started` first, so
 * the caller can always stop it.
 */
export async function startCopy<Filled>(
  options: CopyOptions,
  fillIt: (world: World, signIn: SignInService) => Promise<Filled>,
): Promise<RunningCopy<Filled>> {
  const { name, ports, started } = options;
  const web = `http://127.0.0.1:${ports.web}`;
  const folder = mkdtempSync(join(tmpdir(), 'questionnaire-practice-'));
  started.add('keys folder', () => {
    rmSync(folder, { recursive: true, force: true });
  });
  const password = holdSecret(randomBytes(18).toString('hex'));
  const admin = await startDatabase(name, ports.pg, password, started);
  const { auth: port } = ports;
  const signIn = await startSignIn({ name, password, web, started, port });
  const mail = await startFakeEmailProvider();
  started.add('mock mail', async () => await mail.close());

  // The fixtures read the server's address as they load, so they load once it is known.
  process.env['DATABASE_URL'] = admin;
  process.env['DATABASE_ADMIN_URL'] = admin;
  const { createWorld } = await import('../acceptance/world.ts');
  const { serveApi } = await import('../cli/cli-process-harness.ts');
  const world = await createWorld('practice');
  started.add('made-up business', async () => await world.close());
  const filled = await fillIt(world, signIn);

  const api = await serveApi(world, {
    port: Number(ports.api),
    keys: folder,
    recovery: 'alpha,bravo',
    log: join(options.evidence, 'api.log'),
    settings: apiSettings({ folder, web, mail: mail.origin, signIn, database: world.db.appUrl }),
    spawned: (child) => {
      started.add('API', async () => await endProcess(child));
    },
  });
  await startWeb(web, api.origin, started);

  return { web, mail, world, signIn, admin, filled };
}

/** The questionnaire's copy: one teammate, two clients and the contact who is invited. */
export async function startPrivateCopy(options: CopyOptions): Promise<PrivateCopy> {
  const { web, mail, world, signIn, admin, filled } = await startCopy(options, fillPractice);
  return {
    web,
    mail,
    ...filled,
    makeLogins: async () => await endingsPass(loginSettings(world, admin, signIn), options.started),
  };
}
