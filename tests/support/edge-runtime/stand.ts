// SPDX-License-Identifier: AGPL-3.0-only
//
// A throwaway Supabase for the built functions: their files in the pinned
// runtime, beside a Postgres of their own that answers over TLS, with a
// stand-in for the login service (`main.js`) on the runtime's own HTTPS port.
// Both containers share one network whose only name server is itself, so a
// function finds `localhost` and nothing outside.

import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
// @ts-expect-error -- the shared Docker leak checker is a JavaScript module
import { leakRun } from '../docker-leak.mjs';
import type { Settings } from './functions.ts';

/** The runtime by its version and digest; docs/supply-chain-pins.md records it. */
const EDGE_RUNTIME_IMAGE =
  'supabase/edge-runtime:v1.84.1@sha256:a2aaa904f7e51b98b5167dc7a5e7e07b60f19097fc35dfa817bced48d7a8da35';

const compose = JSON.parse(
  readFileSync(new URL('../../../deploy/staging/compose.json', import.meta.url), 'utf8'),
) as { services: { backups: { image: string } } };

export interface Asked {
  readonly method: string;
  readonly path: string;
  readonly body?: Readonly<Record<string, unknown>>;
  /** Whether the request carried the login service's own key. */
  readonly known: boolean;
}

/** Each function by its name: the built file and the settings it starts with. */
type Functions = ReadonlyMap<string, { readonly file: string; readonly settings: Settings }>;

export interface Stand {
  /** The Postgres server from this machine, as its owner. */
  readonly serverUrl: string;
  readonly loginServiceKey: string;
  serve(functions: Functions): Promise<void>;
  /** One request to a function by its path, a POST when it has a body. */
  ask(request: { path: string; headers?: Settings; body?: string }): Promise<Response>;
  /** What the login service was asked so far, in order. */
  asked(): Promise<readonly Asked[]>;
  close(): void;
}

/** The same database as a function reaches it: over TLS, from inside the network. */
export function fromInside(databaseUrl: string): string {
  const url = new URL(databaseUrl);
  url.host = 'localhost:5432';
  url.searchParams.set('sslmode', 'require');
  return url.toString();
}

function docker(args: readonly string[], env: Settings = {}): string {
  const ran = spawnSync('docker', [...args], {
    encoding: 'utf8',
    timeout: 300_000,
    env: { ...process.env, ...env },
  });
  if (ran.status !== 0) throw new Error(`docker ${args[0] ?? ''}: ${ran.stderr.trim()}`);
  return ran.stdout.trim();
}

const answers = (args: readonly string[]): boolean =>
  spawnSync('docker', [...args], { stdio: 'ignore', timeout: 30_000 }).status === 0;

async function until(what: string, ready: () => Promise<boolean> | boolean): Promise<void> {
  for (let attempt = 0; attempt < 240; attempt += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one look at a time
    if (await ready()) return;
    // oxlint-disable-next-line no-await-in-loop
    await pause(250);
  }
  throw new Error(`${what} never became ready`);
}

function makeCertificate(...args: string[]): void {
  const curve = ['-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1'];
  const common = ['req', '-x509', ...curve, '-nodes', '-days', '2'];
  execFileSync('openssl', [...common, ...args], { stdio: 'pipe' });
}

/** A certificate for `localhost` signed by a made-up authority, under `folder`. */
function certificates(folder: string): void {
  mkdirSync(folder);
  const at = (file: string): string => join(folder, file);
  const own = ['-keyout', at('ca.key'), '-out', at('ca.pem')];
  makeCertificate('-subj', '/CN=made-up authority', ...own);
  const authority = ['-CA', at('ca.pem'), '-CAkey', at('ca.key')];
  const names = ['-addext', 'subjectAltName=DNS:localhost'];
  const leaf = [...names, '-addext', 'basicConstraints=critical,CA:FALSE'];
  const files = ['-keyout', at('server.key'), '-out', at('server.pem')];
  makeCertificate('-subj', '/CN=localhost', ...authority, ...leaf, ...files);
  chmodSync(at('server.key'), 0o600);
}

/** One of the stand's two containers, made with its files in it and started. */
function run(args: readonly string[], env: Settings, name: string, from: string, to: string): void {
  docker(['create', '--name', name, ...args], env);
  docker(['cp', from, `${name}:${to}`]);
  docker(['start', name]);
}

const POSTGRES = [
  'chown postgres /made-up/server.key',
  'exec docker-entrypoint.sh postgres -c ssl=on -c ssl_cert_file=/made-up/server.pem -c ssl_key_file=/made-up/server.key',
].join(' && ');

/** The Postgres, whose network the runtime joins, so both ports are published here. */
async function startPostgres(
  name: string,
  tags: readonly string[],
  password: string,
  certificate: string,
): Promise<void> {
  const args = [
    ['--dns', '127.0.0.1', '--env', 'POSTGRES_PASSWORD', ...tags],
    ['--publish', '127.0.0.1::5432', '--publish', '127.0.0.1::9000'],
    ['--entrypoint', 'sh', compose.services.backups.image, '-c', POSTGRES],
  ].flat();
  run(args, { POSTGRES_PASSWORD: password }, name, certificate, '/made-up');
  const ready = ['exec', name, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres'];
  await until('the Postgres beside the runtime', () => answers(ready));
}

// The runtime trusts an authority only from the container's own store.
const RUNTIME = [
  'cp /functions/made-up/ca.pem /usr/local/share/ca-certificates/made-up.crt',
  'update-ca-certificates >/dev/null 2>&1',
  'exec edge-runtime start --main-service /functions/main --port 9000 --tls 9443 --key /functions/made-up/server.key --cert /functions/made-up/server.pem',
].join(' && ');

/** The runtime, in `network`, with each function's file beside the main service in `folder`. */
function startRuntime(
  [name, network, label]: readonly [name: string, network: string, label: string],
  folder: string,
  functions: Functions,
  loginServiceKey: string,
): void {
  const put = (service: string, file: string): void => {
    mkdirSync(join(folder, service), { recursive: true });
    cpSync(file, join(folder, service, 'index.js'));
  };
  put('main', join(import.meta.dirname, 'main.js'));
  for (const [service, { file }] of functions) put(service, file);
  const settings = [...functions].map(([service, given]) => [service, given.settings] as const);
  const env = {
    FUNCTION_SETTINGS: JSON.stringify(Object.fromEntries(settings)),
    LOGIN_SERVICE_KEY: loginServiceKey,
    NPM_CONFIG_REGISTRY: 'http://localhost:9000/npm/',
    DENO_TLS_CA_STORE: 'system',
  };
  const args = [
    ['--label', label, '--network', `container:${network}`, '--memory', '1g'],
    Object.keys(env).flatMap((key) => ['--env', key]),
    ['--entrypoint', 'sh', EDGE_RUNTIME_IMAGE, '-c', RUNTIME],
  ].flat();
  run(args, env, name, `${folder}/.`, '/functions');
}

export async function openStand(): Promise<Stand> {
  const leaks = leakRun();
  const [database, runtime] = [`ops-test-edge-pg-${leaks.id}`, `ops-test-edge-${leaks.id}`];
  const folder = mkdtempSync(join(tmpdir(), 'edge-runtime-'));
  const [password, loginServiceKey] = [randomBytes(24), randomBytes(24)].map((bytes) =>
    bytes.toString('hex'),
  ) as [string, string];
  const close = (): void => {
    rmSync(folder, { recursive: true, force: true });
    for (const kind of ['container', 'volume'])
      for (const left of (leaks.leftBehind() as string[]).filter((at) => at.startsWith(kind)))
        docker([kind, 'rm', '--force', left.slice(kind.length + 1)]);
  };
  const port = (inner: number): string => {
    const said = docker(['port', database, `${inner}/tcp`]);
    const found = /^127\.0\.0\.1:(\d+)$/mu.exec(said)?.[1];
    if (found === undefined) throw new Error('the stand has no loopback port');
    return found;
  };
  const ask: Stand['ask'] = async ({ path, ...request }) =>
    await fetch(`http://127.0.0.1:${port(9000)}${path}`, {
      ...request,
      method: request.body === undefined ? 'GET' : 'POST',
    });
  try {
    const certificate = join(folder, 'made-up');
    certificates(certificate);
    const tags = leaks.tag('/var/lib/postgresql') as string[];
    await startPostgres(database, tags, password, certificate);
    return {
      serverUrl: `postgres://postgres:${password}@127.0.0.1:${port(5432)}/postgres`,
      loginServiceKey,
      ask,
      asked: async () => (await (await ask({ path: '/asked' })).json()) as readonly Asked[],
      close,
      serve: async (functions) => {
        const at = [runtime, database, leaks.label as string] as const;
        startRuntime(at, folder, functions, loginServiceKey);
        await until('the runtime', async () => {
          const ready = await ask({ path: '/ready' }).catch(() => null);
          return ready?.ok === true;
        });
      },
    };
  } catch (error) {
    close();
    throw error;
  }
}
