// SPDX-License-Identifier: AGPL-3.0-only
//
// The media gate's built file under Deno, where Deno is installed (#4003),
// with rights to its six names, its own port and its store alone, and the
// hosted provider's keys planted beside them. It carries a file's whole way
// against a local HTTPS store: opened, sent, completed, read, downloaded,
// replaced and removed. A file with the same rights that asks for a planted
// key is stopped, so the gate asks for none.
//
// That shows what the file asks for. It is no wall: the hosted runtime takes
// no such limits, and running there has to be shown there.

import { spawn, spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { request as httpsRequest } from 'node:https';
import { createServer, type AddressInfo } from 'node:net';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createMediaGateClient } from '../../apps/api/media-gate-client.ts';
import { GATE_SETTINGS } from '../../apps/media-gate/settings.ts';
import { custodyObjectStore, type ObjectCall } from '../../packages/core-custody/src/index.ts';
import {
  buildGate,
  certificateFor,
  environmentOf,
  PLANTED,
  type BuiltGate,
  type Certificate,
} from './built-media-gate.ts';
import { callerSecret, gateKey, ISSUER } from './media-gate-world.ts';
import { ObjectStore } from './object-store-server.ts';

const STORE_NAME = 'store.localhost';
const secrets = {
  api: callerSecret(),
  scanner: callerSecret(),
  store: `media-canary-${randomBytes(12).toString('hex')}`,
};

interface DenoGate {
  readonly built: BuiltGate;
  readonly tls: Certificate;
  readonly store: ObjectStore;
  /** Where the gate listens. */
  readonly at: string;
  /** Deno's arguments before the file, and the environment, the same for any file. */
  readonly rights: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly said: () => string;
  close(): Promise<void>;
}

const freePort = async (): Promise<number> =>
  await new Promise((found) => {
    const probe = createServer();
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => found(port));
    });
  });

const rightsFor = (caFile: string, port: number, storeHost: string): readonly string[] => [
  'run',
  '--no-prompt',
  '--no-remote',
  '--no-npm',
  '--no-config',
  '--no-lock',
  '--cert',
  caFile,
  `--allow-env=${GATE_SETTINGS.join(',')}`,
  `--allow-net=127.0.0.1:${port},${storeHost}`,
];

async function openDenoGate(): Promise<DenoGate> {
  const built = buildGate();
  const tls = certificateFor(STORE_NAME, built.folder);
  const store = new ObjectStore(secrets.store, { ...tls, name: STORE_NAME });
  const origin = await store.listen();
  const port = await freePort();
  const rights = rightsFor(tls.caFile, port, new URL(origin).host);
  const env = {
    ...environmentOf(secrets, origin),
    PATH: process.env['PATH'] ?? '',
    HOME: built.folder,
    NO_COLOR: '1',
    DENO_SERVE_ADDRESS: `tcp:127.0.0.1:${port}`,
  };
  const gate = spawn('deno', [...rights, built.file], { env });
  let said = '';
  const heard = (chunk: Buffer): void => {
    said += chunk.toString('utf8');
  };
  gate.stdout.on('data', heard);
  gate.stderr.on('data', heard);
  return {
    built,
    tls,
    store,
    at: `http://127.0.0.1:${port}/`,
    rights,
    env,
    said: () => said,
    close: async () => {
      gate.kill('SIGKILL');
      await store.close();
      built.remove();
    },
  };
}

/** A person's own request to a signed link, over the made-up authority. */
const sentTo = async (
  { ca }: Certificate,
  method: 'PUT' | 'GET',
  url: string,
  body = Buffer.alloc(0),
): Promise<{ status: number; body: Buffer }> =>
  await new Promise((done, failed) => {
    const sent = httpsRequest(url, { method, ca, agent: false }, (response) => {
      const chunks: Buffer[] = [];
      response.on('data', (chunk: Buffer) => chunks.push(chunk));
      response.on('end', () =>
        done({ status: response.statusCode ?? 0, body: Buffer.concat(chunks) }),
      );
    });
    sent.on('error', failed);
    sent.end(body);
  });

const ready = <T extends object>(answer: T): Exclude<T, { readonly refused: unknown }> => {
  if ('refused' in answer) throw new Error(`refused: ${String(answer.refused)}`);
  return answer as Exclude<T, { readonly refused: unknown }>;
};

const hasDeno = spawnSync('deno', ['--version']).status === 0;
const underDeno = it.skipIf(!hasDeno);
let world: DenoGate;

/** Waits until the gate answers at all: a GET, refused. */
async function listening({ at, said }: DenoGate): Promise<void> {
  const until = Date.now() + 20_000;
  while (Date.now() < until) {
    // oxlint-disable-next-line no-await-in-loop -- asked again until it listens
    const response = await fetch(at).catch(() => null);
    if (response?.status === 405) return;
    // oxlint-disable-next-line no-await-in-loop -- asked again until it listens
    await setTimeout(100);
  }
  throw new Error(`the gate never listened: ${said()}`);
}

beforeAll(async () => {
  if (!hasDeno) return;
  world = await openDenoGate();
  await listening(world);
}, 40_000);

afterAll(async () => {
  await world?.close();
});

const client = (secret: string): ObjectCall =>
  createMediaGateClient(ISSUER, secret, async (_url, init) => await fetch(world.at, init));

underDeno('a file with the same rights that asks for a planted key is stopped', () => {
  const nosy = join(world.built.folder, 'nosy.js');
  writeFileSync(nosy, "console.log(Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'));");
  const stopped = spawnSync('deno', [...world.rights, nosy], { env: world.env, encoding: 'utf8' });
  expect(stopped.status).not.toBe(0);
  expect(stopped.stderr).toContain('NotCapable');
  expect(stopped.stdout).toBe('');
});

underDeno('a file is opened, sent, completed, read, downloaded and removed', async () => {
  const { store, tls } = world;
  const business = randomUUID();
  const app = custodyObjectStore({ object: client(secrets.api) }, 'media', business);
  const key = gateKey(business);
  const body = Buffer.from([0, 255, 128, 1, 2, 3]);
  expect(await app.head(key)).toEqual({ absent: true });
  const { uploadId } = ready(await app.open(key));
  const part = ready(await app.signPart(key, uploadId, 1, 300));
  expect((await sentTo(tls, 'PUT', part.url, body)).status).toBe(200);
  expect(await app.listParts(key, uploadId)).toEqual([{ partNumber: 1, byteCount: 6 }]);
  expect(await app.complete(key, uploadId, [1])).toEqual({ byteCount: 6, digest: null });
  expect(await app.readRange(key, 1, 3)).toEqual(new Uint8Array([255, 128, 1]));
  const { tag } = ready(await app.head(key)) as { tag: string };
  const link = ready(await app.signRead(key, 60, undefined, 'attachment', tag));
  expect((await sentTo(tls, 'GET', link.url)).body).toEqual(body);
  store.objects.set(key, new Uint8Array(6));
  expect(await app.signRead(key, 60, undefined, 'attachment', tag)).toEqual({
    refused: 'OBJECT_CHANGED',
  });
  expect(await app.remove(key)).toBe(true);
  expect(await app.head(key)).toEqual({ absent: true });
});

underDeno('a redirect is not followed, and the scanner may not remove', async () => {
  const { store } = world;
  const key = gateKey();
  const elsewhere = { status: 307, headers: { location: `${store.origin}/elsewhere` } };
  store.answerNext((seen) => seen.method === 'DELETE', elsewhere);
  const remove = async (secret: string) =>
    await client(secret)('media', 'remove', { key }, Date.now() + 5_000);
  expect(await remove(secrets.api)).toEqual({ kind: 'fault', fault: 'redirect', sent: true });
  expect(await remove(secrets.scanner)).toEqual({ kind: 'refused', code: 'GATE_REFUSED' });
  expect(store.seen.some((seen) => seen.path === '/elsewhere')).toBe(false);
});

underDeno('nothing it wrote holds a secret, its own or a planted one', () => {
  for (const secret of [...Object.values(secrets), ...Object.values(PLANTED)])
    expect(world.said().includes(secret)).toBe(false);
});
