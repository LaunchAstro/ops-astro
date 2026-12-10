// SPDX-License-Identifier: AGPL-3.0-only
// A file that resets or migrates from empty needs its own cluster: database
// names do not isolate pg_authid or comments on shared roles. Named conformance
// runs already run one file at a time on their own fixture server, whose
// counters the runner measures, so they keep that server.
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setTimeout as pause } from 'node:timers/promises';
// @ts-expect-error -- the shared Docker leak checker is a JavaScript module
import { leakRun } from './docker-leak.mjs';

const staging = JSON.parse(
  readFileSync(new URL('../../deploy/staging/compose.json', import.meta.url), 'utf8'),
) as { services: { backups: { image: string } } };

export interface PrivatePostgres {
  readonly url: string;
  close(): void;
}

function removeOwnResources(
  leaks: { leftBehind(): string[] },
  docker: (args: string[]) => { status: number | null },
): void {
  for (const kind of ['container', 'volume']) {
    for (const resource of leaks.leftBehind().filter((item) => item.startsWith(`${kind} `))) {
      const id = resource.slice(kind.length + 1);
      const removed = docker(
        kind === 'container' ? ['rm', '--force', '--volumes', id] : ['volume', 'rm', id],
      );
      if (removed.status !== 0) throw new Error('private Postgres: could not remove its resource');
    }
  }
  if (leaks.leftBehind().length > 0) throw new Error('private Postgres: left Docker resources');
}

export async function privatePostgres(serverUrl: string): Promise<PrivatePostgres> {
  if (process.env['SUITE_PART'] !== undefined) return { url: serverUrl, close() {} };
  const leaks = leakRun();
  const name = `ops-test-private-${leaks.id}`;
  const password = randomBytes(24).toString('hex');
  const docker = (args: string[]) =>
    spawnSync('docker', args, {
      encoding: 'utf8',
      timeout: 30_000,
      env: { ...process.env, POSTGRES_PASSWORD: password },
    });
  const close = (): void => removeOwnResources(leaks, docker);
  try {
    const started = docker([
      'run',
      '--pull=never',
      '--detach',
      '--name',
      name,
      '--env',
      'POSTGRES_PASSWORD',
      '--publish',
      '127.0.0.1::5432',
      ...leaks.tag('/var/lib/postgresql'),
      staging.services.backups.image,
    ]);
    if (started.status !== 0) {
      throw new Error('private Postgres: could not start the pinned local image');
    }
    await waitForTcp(() =>
      docker(['exec', name, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres']),
    );
    const port = docker(['port', name, '5432/tcp']);
    const number = /^127\.0\.0\.1:(\d+)\s*$/u.exec(port.stdout)?.[1];
    if (port.status !== 0 || number === undefined)
      throw new Error('private Postgres: no loopback port');
    return { url: `postgres://postgres:${password}@127.0.0.1:${number}/postgres`, close };
  } catch (error) {
    close();
    throw error;
  }
}

async function waitForTcp(readyCheck: () => { status: number | null }): Promise<void> {
  let ready = false;
  for (let attempt = 0; attempt < 60 && !ready; attempt += 1) {
    ready = readyCheck().status === 0;
    // TCP stays closed during the entrypoint's temporary socket-only server.
    // oxlint-disable-next-line no-await-in-loop -- wait for this server's readiness
    if (!ready) await pause(250);
  }
  if (!ready) throw new Error('private Postgres: TCP never became ready');
}
