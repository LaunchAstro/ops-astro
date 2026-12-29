// SPDX-License-Identifier: AGPL-3.0-only
// #3752: on 24 December 2026 Docker started no container for hours and every check that
// needs a database only looked slow or red. scripts/ops/docker-ready.mjs names that
// within a minute, and names each folder macOS guards.
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// @ts-expect-error -- a plain JavaScript script, with no declarations
import { LIMIT_SECONDS, STOP_SECONDS } from '../../scripts/ops/docker-ready.mjs';
import { read } from './nightly-parts-faults.fixture.ts';

vi.setConfig({ testTimeout: 30_000 });

const repo = resolve(import.meta.dirname, '../..');
const script = join(repo, 'scripts/ops/docker-ready.mjs');
const FROZEN = 75;
const REFUSED = 69;
// Never returns, shrugs off TERM, and leaves a child holding its output.
const HANG = `trap '' TERM; /bin/sleep 20 & wait; /bin/sleep 20`;

// The same with no child: a start hands its own output on, which a child would keep open here.
const HANG_ALONE = `trap '' TERM; exec /bin/sleep 20`;

let home = '';
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'docker-ready-')));
  mkdirSync(join(home, 'bin'));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

/** Puts in place a stand-in Docker whose `case "$*"` arms are `arms`; all else answers at once. */
const standIn = (arms: string, env: Record<string, string> = {}): NodeJS.ProcessEnv => {
  writeFileSync(
    join(home, 'bin/docker'),
    `#!/bin/bash\necho "$*" >>"${join(home, 'calls')}"\ncase "$*" in\n${arms}\nesac\nexit 0\n`,
    { mode: 0o755 },
  );
  return {
    ...process.env,
    HOME: home,
    PATH: `${join(home, 'bin')}:${process.env['PATH'] ?? ''}`,
    OA_DOCKER_LIMIT: '1',
    ...env,
  };
};
const begin = (arms: string, args: string[]) =>
  spawn(process.execPath, [script, ...args], { env: standIn(arms), stdio: 'ignore' });
/** Runs the script on that Docker to its end. */
const look = (arms: string, args: string[], more: Record<string, string> = {}) => {
  const env = standIn(arms, more);
  const began = Date.now();
  const done = spawnSync(process.execPath, [script, ...args], {
    encoding: 'utf8',
    timeout: 15_000,
    env,
  });
  return {
    status: done.status,
    out: done.stdout + done.stderr,
    calls: read(join(home, 'calls')).split('\n').filter(Boolean),
    ms: Date.now() - began,
  };
};

describe('a look at Docker before a runner starts', () => {
  it('starts one plain container, then one with the folder mounted, and says it is ready', () => {
    const folder = join(home, 'run');
    mkdirSync(folder);
    const { status, out, calls } = look('', [folder]);
    expect(status, out).toBe(0);
    expect(out).toContain('docker-ready: Docker starts containers');
    const [plain, mounted, ...more] = calls.filter((line) => line.startsWith('run '));
    expect(more).toEqual([]);
    expect(plain).not.toContain('--mount');
    expect(mounted).toContain(`--mount type=bind,source=${folder},target=/look0,readonly`);
  });

  it.each([
    ['a plain container', 'run*', 'a plain container'],
    ['a container with a folder mount', '*--mount*', 'a container with a folder mount'],
    ['any answer at all', '*', 'its own list of images'],
  ])('names a frozen Docker that never gives %s', (_what, arm, named) => {
    const { status, out, ms } = look(`${arm}) ${HANG} ;;`, [home]);
    expect(status, out).toBe(FROZEN);
    expect(out).toContain('DOCKER FROZEN');
    expect(out).toContain(named);
    expect(out).toContain('proves nothing');
    expect(ms).toBeLessThan(12_000);
  });

  it('is done within a minute at its default limit, whichever start hangs', () => {
    // A look is two starts and the removal of the stuck one; a start is its own limit and one look.
    expect(2 * LIMIT_SECONDS + STOP_SECONDS).toBeLessThan(60);
  });

  it('tells a Docker that is not running from a frozen one', () => {
    const { status, out } = look(
      `*) echo 'Cannot connect to the Docker daemon' >&2; exit 1 ;;`,
      [],
    );
    expect(status, out).toBe(REFUSED);
    expect(out).toContain('Cannot connect to the Docker daemon');
    expect(out).not.toContain('FROZEN');
  });

  it('fetches a missing image first, under a limit of its own', () => {
    const { status, out, calls } = look(
      `'image inspect'*) echo 'Error: No such image: x' >&2; exit 1 ;;\npull*) /bin/sleep 2 ;;`,
      [],
    );
    expect(status, out).toBe(0);
    expect(calls.some((line) => line.startsWith('pull '))).toBe(true);
  });
});

describe('the folders a runner works in', () => {
  it('names every one under Desktop, Documents or Downloads, and goes on', () => {
    for (const folder of ['Desktop/a', 'Documents/b', 'Downloads/c', 'runs'])
      mkdirSync(join(home, folder), { recursive: true });
    symlinkSync(join(home, 'Desktop/a'), join(home, 'linked'));
    const folders = ['Desktop/a', 'Documents/b', 'Downloads/c', 'runs', 'linked', 'Desktop/new/x'];
    const { status, out } = look(
      '',
      folders.map((folder) => join(home, folder)),
    );
    expect(status, out).toBe(0);
    const named = out.split('\n').filter((line) => line.includes('GUARDED FOLDER'));
    expect(named).toHaveLength(5);
    const places = named.map((line) => /GUARDED FOLDER ([^:]+):/u.exec(line)?.[1]);
    expect(places).toEqual(folders.filter((f) => f !== 'runs').map((f) => join(home, f)));
  });
});

const start = ['--start', 'run', '-d', '--name', 'db', '-e', 'PW=made-up-value', 'image'];

describe('a container start', () => {
  it('passes the answer and the exit code of Docker through', () => {
    const good = look(`'run -d'*) echo cid-1 ;;`, start);
    expect(good.status, good.out).toBe(0);
    expect(good.out).toBe('cid-1\n');
    const bad = look(`'run -d'*) echo 'name is taken' >&2; exit 125 ;;`, start);
    expect(bad.status).toBe(125);
    expect(bad.out).toContain('name is taken');
  });
});

describe('a container start past its limit', () => {
  it('of a Docker that is only slow is named and then waited for', () => {
    // Every start takes longer than the limit, so the first look misses too.
    const { status, out } = look(
      `*--rm*) exec /bin/sleep 20 ;;\n'run -d'*) /bin/sleep 3; echo cid-slow ;;`,
      start,
    );
    expect(status, out).toBe(0);
    expect(out).toContain('DOCKER FROZEN, or far too slow');
    expect(out).toContain('cid-slow');
    expect(out).not.toContain('was ended');
  });

  it('takes its docker client with it when it is told to stop', async () => {
    const pidFile = join(home, 'client');
    const child = begin(`'run -d'*) echo $$ >"${pidFile}"; ${HANG_ALONE} ;;`, start);
    const closed = once(child, 'exit');
    await vi.waitFor(() => expect(read(pidFile)).toMatch(/\d/u), 10_000);
    child.kill('SIGTERM');
    expect(await closed).toEqual([143, null]);
    const pid = Number(read(pidFile));
    await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(), 5_000);
  });

  it('is ended and named when Docker is frozen, without its arguments', () => {
    const { status, out, ms } = look(`run*) ${HANG_ALONE} ;;`, start);
    expect(status, out).toBe(FROZEN);
    expect(out).toContain('DOCKER FROZEN');
    expect(out).not.toContain('made-up-value');
    expect(ms).toBeLessThan(12_000);
  });

  it('is waited for while Docker still starts others, as during a slow image fetch', () => {
    const { status, out } = look(`'run -d'*) /bin/sleep 3; echo cid-slow ;;`, start);
    expect(status, out).toBe(0);
    expect(out).toBe('cid-slow\n');
  });

  it('is ended at the fetch limit even then', () => {
    const { status, out } = look(`'run -d'*) ${HANG_ALONE} ;;`, start, {
      OA_DOCKER_FETCH_LIMIT: '2',
    });
    expect(status, out).toBe(FROZEN);
    expect(out).toContain('did not start within 2 s');
  });
});
