// SPDX-License-Identifier: AGPL-3.0-only
//
// Docker networks a test makes are gone however its run ends (#3747). The rule
// half gives the sweep each kind of network it must leave alone. The live half
// stops a run part-way. It needs Docker: skipped on a machine without it, and
// failing in CI, where Docker is always present.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  mayRemove,
  processGone,
  removeRun,
  RUN,
  sweepTestNetworks,
  testNetworks,
} from '../support/test-networks.ts';

const gone = () => true;
const { labels } = testNetworks();

describe('which networks the sweep may remove', () => {
  it('one whose run is gone, with nothing on it but stopped containers of that run', () => {
    expect(mayRemove(labels, [], gone)).toBe(true);
    expect(mayRemove(labels, [{ state: 'exited', run: labels[RUN]! }], gone)).toBe(true);
  });

  it('none whose run is still going, by the process it names', () => {
    expect(mayRemove(labels, [])).toBe(false);
  });

  it('none without the whole label, whatever else it carries', () => {
    expect(mayRemove({}, [], gone)).toBe(false);
    for (const key of Object.keys(labels)) {
      const { [key]: _dropped, ...rest } = labels;
      expect(mayRemove(rest, []), key).toBe(false);
    }
    expect(mayRemove({ ...labels, [RUN]: '' }, [], gone)).toBe(false);
  });

  it('none made from another machine, whose processes cannot be seen here', () => {
    expect(mayRemove({ ...labels, 'ops-astro.test-host': `not-${hostname()}` }, [], gone)).toBe(
      false,
    );
  });

  it('none in use: a running container, or any container of another run or none', () => {
    const run = labels[RUN]!;
    for (const one of [
      { state: 'running', run },
      { state: 'created', run },
      { state: 'paused', run },
      { state: 'exited', run: 'another' },
      { state: 'exited', run: '' },
    ])
      expect(mayRemove(labels, [one], gone), JSON.stringify(one)).toBe(false);
  });
});

describe('when a process counts as gone', () => {
  const started = Number(labels['ops-astro.test-process-started']);

  it('once it has ended, or its number belongs to a later process', () => {
    const ended = spawnSync(process.execPath, ['-e', '']);
    expect(processGone(ended.pid, Date.now())).toBe(true);
    expect(processGone(process.pid, started - 3_600_000)).toBe(true);
  });

  it('not while it runs, and not when the label cannot be read', () => {
    expect(processGone(process.pid, started)).toBe(false);
    expect(processGone(process.pid, Number.NaN)).toBe(false);
    expect(processGone(Number.NaN, started)).toBe(false);
    expect(processGone(0, started)).toBe(false);
  });
});

it('labels what makes a network or a container, and no other command', () => {
  const networks = testNetworks();
  const flags = Object.entries(networks.labels).flatMap(([k, v]) => ['--label', `${k}=${v}`]);
  expect(networks.labelled(['network', 'create', 'n'])).toEqual([
    'network',
    'create',
    ...flags,
    'n',
  ]);
  expect(networks.labelled(['run', '--rm', 'i'])).toEqual(['run', ...flags, '--rm', 'i']);
  expect(networks.labelled(['create', 'i'])).toEqual(['create', ...flags, 'i']);
  for (const other of [
    ['network', 'rm', 'n'],
    ['exec', 'c', 'run'],
    ['compose', 'create'],
  ])
    expect(networks.labelled(other)).toEqual(other);
});

const dockerUp = spawnSync('docker', ['info'], { stdio: 'ignore' }).status === 0;
const live = dockerUp || process.env['CI'] ? describe : describe.skip;
const image = String(
  JSON.parse(readFileSync('deploy/staging/compose.json', 'utf8')).services.backups.image,
);
const exists = (kind: 'network' | 'container', id: string): boolean =>
  spawnSync('docker', [kind, 'inspect', id], { stdio: 'ignore' }).status === 0;

type Made = { network: string; container: string; labels: Record<string, string> };

const owners: { child: ChildProcess; run?: string }[] = [];

/** A run of its own process, with a network and a running container on it. */
async function start(watched: 'watched' | 'alone'): Promise<{ child: ChildProcess } & Made> {
  const script = fileURLToPath(new URL('test-networks-owner.fixture.ts', import.meta.url));
  const child = spawn(process.execPath, [script, image, watched], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const owner: (typeof owners)[number] = { child };
  owners.push(owner);
  const [line] = (await once(child.stdout, 'data')) as [Buffer];
  const made = JSON.parse(String(line)) as Made;
  owner.run = made.labels[RUN]!;
  return { child, ...made };
}

async function stop(child: ChildProcess, signal: NodeJS.Signals): Promise<void> {
  const ended = once(child, 'exit');
  child.kill(signal);
  await ended;
}

live('a run stopped part-way', () => {
  afterEach(() => {
    for (const { child, run } of owners.splice(0)) {
      child.kill('SIGKILL');
      if (run !== undefined) removeRun(run);
    }
  });

  it.each(['SIGTERM', 'SIGKILL'] as const)(
    'by %s leaves no network and no container',
    async (signal) => {
      const { child, network, container } = await start('watched');
      expect(exists('network', network)).toBe(true);
      await stop(child, signal);
      await vi.waitFor(
        () => {
          expect(exists('container', container)).toBe(false);
          expect(exists('network', network)).toBe(false);
        },
        { timeout: 30_000, interval: 250 },
      );
    },
    60_000,
  );

  it('with its watcher stopped too leaves a network the next run removes, once nothing is on it', async () => {
    const { child, network, container } = await start('alone');
    // Still going: another run's sweep leaves it.
    expect(sweepTestNetworks()).not.toContain(network);
    await stop(child, 'SIGKILL');
    // Gone, but a container still runs on it.
    expect(sweepTestNetworks()).not.toContain(network);
    expect(exists('network', network)).toBe(true);
    spawnSync('docker', ['rm', '--force', '--volumes', container], { stdio: 'ignore' });
    const next = testNetworks();
    next.open();
    next.close();
    expect(exists('network', network)).toBe(false);
  }, 60_000);
});
