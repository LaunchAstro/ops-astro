// SPDX-License-Identifier: AGPL-3.0-only
//
// The pinned ClamAV as the M5 runs it (#4004): the scanning service of
// deploy/m5/file-scanner.compose.yml, with a signature of the harmless test
// text in place of the downloaded set, so nothing is fetched here. What the
// settings must turn on, and what the container may not do, is the engine's
// own word and the container's own state.

import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { crc32 } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createEngine,
  SCANNING_CONTAINER,
  type Judgement,
} from '../../apps/file-scanner/engine.ts';
import { scanFile } from '../../apps/file-scanner/scan.ts';
import {
  chunksOf,
  claimedScan,
  digestOf,
  sourceOf,
  standingStill,
  TAG,
} from '../custody/file-scanner-world.ts';

const ROOT = resolve(import.meta.dirname, '../..');
const COMPOSE = join(ROOT, 'deploy/m5/file-scanner.compose.yml');
const project = `ops-astro-scan-case-${randomBytes(4).toString('hex')}`;
const container = `${project}-clamd-1`;
const VIRUS = `made-up test virus ${randomBytes(8).toString('hex')}`;
let folder = '';

const docker = (...args: string[]): string =>
  execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const compose = (...args: string[]): string =>
  docker('compose', '-p', project, '-f', COMPOSE, '-f', join(folder, 'case.yml'), ...args);
const engine = createEngine({ container });
const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
const judged = async (file: Uint8Array): Promise<Judgement> =>
  await engine.judge(chunksOf(file), AbortSignal.timeout(60_000));

/** A zip of one stored file; `locked` sets the flag of a password-locked one. */
function zipOf(inner: Uint8Array, locked = false): Uint8Array {
  const name = Buffer.from('a.zip');
  const common = Buffer.alloc(26);
  common.writeUInt16LE(20, 0);
  common.writeUInt16LE(locked ? 1 : 0, 2);
  common.writeUInt32LE(crc32(inner), 10);
  common.writeUInt32LE(inner.byteLength, 14);
  common.writeUInt32LE(inner.byteLength, 18);
  common.writeUInt16LE(name.byteLength, 22);
  const local = Buffer.concat([Buffer.from('PK\u0003\u0004'), common, name, inner]);
  const central = Buffer.concat([
    Buffer.from('PK\u0001\u0002'),
    Buffer.from([20, 0]),
    common,
    Buffer.alloc(14),
    name,
  ]);
  const end = Buffer.alloc(22);
  end.write('PK\u0005\u0006', 'latin1');
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.byteLength, 12);
  end.writeUInt32LE(local.byteLength, 16);
  return Buffer.concat([local, central, end]);
}

/** Starts the engine with these mounts over the file's own, and waits until it answers. */
async function start(...volumes: readonly string[]): Promise<void> {
  writeFileSync(join(folder, 'case.yml'), JSON.stringify({ services: { clamd: { volumes } } }));
  compose('up', '--detach', '--no-deps', 'clamd');
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    // oxlint-disable-next-line no-await-in-loop -- until the engine answers
    if ((await judged(bytes('ready?'))).kind !== 'gone') return;
  }
  throw new Error(`the engine did not start: ${compose('logs', '--tail', '20', 'clamd')}`);
}
const signaturesMount = (): string => `${join(folder, 'signatures')}:/var/lib/clamav:ro`;

beforeAll(async () => {
  // Under the checkout: a Mac's Docker may not see the system's temporary folder.
  mkdirSync(join(ROOT, '.local'), { recursive: true });
  folder = mkdtempSync(join(ROOT, '.local/file-scanner-case-'));
  const signatures = join(folder, 'signatures');
  mkdirSync(signatures);
  const signature = Buffer.from(VIRUS).toString('hex');
  writeFileSync(join(signatures, 'case.ndb'), `Made.Up.Virus:0:*:${signature}\n`);
  chmodSync(folder, 0o755);
  chmodSync(signatures, 0o755);
  chmodSync(join(signatures, 'case.ndb'), 0o644);
  await start(signaturesMount());
}, 300_000);
afterAll(() => {
  if (folder === '') return;
  compose('down', '--volumes', '--timeout', '5');
  rmSync(folder, { recursive: true, force: true });
}, 60_000);

interface Service {
  network_mode?: string;
  networks?: object;
  image: string;
  volumes: { target: string; read_only?: boolean }[];
}
const writes = (service: Service): string[] =>
  service.volumes.filter((mount) => mount.read_only !== true).map((mount) => mount.target);

// oxlint-disable-next-line max-lines-per-function -- the cases share one container
describe('the pinned engine', () => {
  it('passes a clean text and a clean zip, by the digest of what it read', async () => {
    for (const file of [bytes('A clean text.'), zipOf(bytes('A clean text.'))]) {
      // oxlint-disable-next-line no-await-in-loop -- one engine
      expect(await judged(file)).toEqual({ kind: 'clean', digest: digestOf(file) });
    }
  });

  it('reads a file of 25 MiB whole, and finds what stands at its very end', async () => {
    const file = Buffer.concat([Buffer.alloc(25 * 1024 * 1024 - VIRUS.length), bytes(VIRUS)]);
    expect(await judged(file)).toEqual({
      kind: 'found',
      name: expect.stringContaining('Made.Up.Virus') as string,
      digest: digestOf(file),
    });
  });

  it('refuses a password-locked zip and one packed past its limits, by their names', async () => {
    expect(await judged(zipOf(bytes('locked, made up'), true))).toMatchObject({
      kind: 'found',
      name: expect.stringMatching(/^Heuristics\.Encrypted\./u) as string,
    });
    let packed = zipOf(bytes('deep'));
    for (let depth = 0; depth < 40; depth += 1) packed = zipOf(packed);
    expect(await judged(packed)).toMatchObject({
      kind: 'found',
      name: expect.stringMatching(/^Heuristics\.Limits\.Exceeded/u) as string,
    });
  });

  it('gives no verdict on a file that breaks off, and keeps nothing of any file', async () => {
    const broken = chunksOf(bytes('a file that breaks off'), true);
    expect(await engine.judge(broken, AbortSignal.timeout(60_000))).toEqual({ kind: 'gone' });
    await expect
      .poll(() => docker('exec', container, 'ls', '/tmp').trim(), { timeout: 15_000 })
      .toBe('');
  });

  it('ends a scan whose client was killed for time, and frees its place', async () => {
    // More of them than the engine has threads (MaxThreads 2).
    for (let time = 0; time < 3; time += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one after another, as the scanner does
      const killed = await engine.judge(standingStill(), AbortSignal.timeout(1_500));
      expect(killed).toEqual({ kind: 'gone' });
    }
    await expect
      .poll(() => docker('top', container), { timeout: 15_000 })
      .not.toMatch(/clamdscan|sha256sum/u);
    expect(docker('exec', container, 'ls', '/tmp').trim()).toBe('');
    expect(await judged(bytes('A clean text.'))).toMatchObject({ kind: 'clean' });
  });

  it('has no network, no right and no place to write but its own memory', () => {
    const [state] = JSON.parse(docker('inspect', container)) as {
      Config: { User: string; Image: string };
      HostConfig: Record<string, unknown>;
      Mounts: { Destination: string; RW: boolean }[];
    }[];
    expect(state?.Config.User).toBe('clamav');
    expect(state?.Config.Image).toMatch(/@sha256:[0-9a-f]{64}$/u);
    expect(state?.HostConfig).toMatchObject({
      NetworkMode: 'none',
      ReadonlyRootfs: true,
      Privileged: false,
      CapDrop: ['ALL'],
      SecurityOpt: ['no-new-privileges:true'],
      Memory: 4 * 1024 ** 3,
    });
    expect(state?.Mounts.map(({ Destination, RW }) => [Destination, RW]).toSorted()).toEqual([
      ['/etc/ops-astro/clamd.conf', false],
      ['/var/lib/clamav', false],
    ]);
  });

  it('is the container the scanner calls, and the fetcher alone has a network', () => {
    const { name, services } = JSON.parse(
      docker('compose', '-f', COMPOSE, 'config', '--format', 'json'),
    ) as { name: string; services: Record<'clamd' | 'freshclam', Service> };
    expect(`${name}-clamd-1`).toBe(SCANNING_CONTAINER);
    expect(services.clamd.network_mode).toBe('none');
    expect(services.clamd.networks).toBeUndefined();
    expect(Object.keys(services.freshclam.networks ?? {})).toEqual(['signatures']);
    expect(services.freshclam.image).toBe(services.clamd.image);
    expect([writes(services.clamd), writes(services.freshclam)]).toEqual([[], ['/var/lib/clamav']]);
  });

  // Last, as it starts the engine again with a time limit of one millisecond.
  it('names its time limit as the scanner expects, which defers and never refuses', async () => {
    const settings = readFileSync(join(ROOT, 'deploy/m5/file-scanner/clamd.conf'), 'utf8');
    const hurried = settings.replace(/^MaxScanTime .*$/mu, 'MaxScanTime 1');
    expect(hurried).not.toBe(settings);
    const file = join(folder, 'clamd.conf');
    writeFileSync(file, hurried);
    chmodSync(file, 0o644);
    await start(signaturesMount(), `${file}:/etc/ops-astro/clamd.conf:ro`);
    const slow = zipOf(randomBytes(20 * 1024 * 1024));
    expect(await judged(slow)).toMatchObject({
      kind: 'found',
      name: 'Heuristics.Limits.Exceeded.MaxScanTime',
    });
    const source = sourceOf({ kind: 'object', tag: TAG, body: chunksOf(slow) });
    expect(await scanFile(claimedScan(slow), { source, engine })).toEqual({
      kind: 'deferred',
      reason: 'time_out',
    });
  }, 180_000);
});
