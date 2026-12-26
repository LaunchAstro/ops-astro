// SPDX-License-Identifier: AGPL-3.0-only
//
// The practice run's private copy (`questionnaire-practice-run.ts`): Postgres as the journey
// command starts it, the pinned sign-in service beside it, the real API server with mock mail
// and password setup on, and the web app. Everything listens on 127.0.0.1 and everything the
// copy holds is made up. Each part says how it is taken down as soon as it exists, so `stop`
// removes a copy that only half started: containers and the network by the id this run was given,
// processes by the group or handle this run made.

import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  startFakeEmailProvider,
  type FakeEmailProvider,
} from '../../packages/core-connectors/src/index.ts';
import { addContact } from '../../packages/core-records/src/people/contacts.ts';
import { checkLines } from '../../packages/core-records/src/people/contact-values.ts';
import { installBrandVoiceType } from '../../packages/core-records/src/voice/brand-voice-type.ts';
import {
  DOCKER,
  refusalsBeforeStarting,
  run,
  startPostgres,
} from '../../scripts/local/journey-stack.ts';
import type { World } from '../acceptance/world.ts';
import { insertLogin, insertMapping } from '../identity/fixture.ts';
import {
  answersOk,
  AUTH_IMAGE,
  endProcess,
  removeNamed,
  startSignIn,
  until,
  type SignIn,
  type SignInService,
  type Started,
} from './questionnaire-practice-sign-in.ts';
import { dockerIsHere } from './questionnaire-practice-refusals.ts';
import { holdSecret } from './redact.ts';

const ROOT = resolve(import.meta.dirname, '../..');
export interface PrivateCopy {
  readonly web: string;
  readonly mail: FakeEmailProvider;
  /** The teammate who invites and reads; an administrator of the made-up business. */
  readonly team: SignIn;
  readonly client: { readonly id: string; readonly name: string };
  readonly contact: { readonly personId: string; readonly email: string };
  /** Another client of the same business, which the first may never see. */
  readonly other: { readonly id: string; readonly name: string };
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

const made = (name: string): string => `${name}-${randomUUID().slice(0, 8)}@example.test`;

/** The made-up business's people and clients: one teammate to sign in, two clients, one contact. */
async function fill(world: World, signIn: SignInService) {
  const adminActor = world.ada.actorId as string;
  const subject = randomUUID();
  const team = { email: made('team'), password: holdSecret(`team ${randomUUID()}`) };
  await signIn.makeUser(subject, team);
  const client = { id: randomUUID(), name: 'Made-up Bakery' };
  const other = { id: randomUUID(), name: 'Neighbouring Florist' };
  const email = made('casey');
  const lines = checkLines({ name: 'Casey Contact', email }, true);
  if (!lines.ok) throw new Error(`the contact was refused: ${lines.refusal.code}`);
  const personId = await world.db.app.withBusiness(world.alpha, async (tx) => {
    await insertMapping(
      tx,
      await insertLogin(tx, subject),
      world.ada.personId as string,
      adminActor,
    );
    await installBrandVoiceType(tx);
    // Mail goes out under the business's worker, as system work.
    await tx.query(
      `insert into public.actors (business_id, id, kind, person_id, active)
       values ($1, $2, 'worker', null, true)`,
      [tx.businessId, randomUUID()],
    );
    for (const one of [client, other]) {
      // eslint-disable-next-line no-await-in-loop -- one client after the other
      await tx.query(
        `insert into public.clients (business_id, id, name, created_by_actor_id)
         values ($1, $2, $3, $4)`,
        [tx.businessId, one.id, one.name, adminActor],
      );
    }
    const added = await addContact(tx, {
      clientId: client.id,
      actorId: adminActor,
      byAgent: false,
      lines: lines.lines,
      main: true,
    });
    if (!added.ok) throw new Error(`the contact was refused: ${added.refusal.code}`);
    return added.personId;
  });
  return { team, client, other, contact: { personId, email } };
}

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

/** Build the copy. What it starts goes into `started` first, so the caller can always stop it. */
export async function startPrivateCopy(options: {
  readonly name: string;
  readonly ports: Ports;
  readonly evidence: string;
  readonly started: Started;
}): Promise<PrivateCopy> {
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
  const filled = await fill(world, signIn);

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

  return {
    web,
    mail,
    ...filled,
    makeLogins: async () => await endingsPass(loginSettings(world, admin, signIn), started),
  };
}
