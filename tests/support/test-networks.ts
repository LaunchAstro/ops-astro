// SPDX-License-Identifier: AGPL-3.0-only
//
// Docker networks a test run makes, gone however the run ends (#3747). A run
// stopped part-way never reached its own clean-up, and each network it left
// held an address range until Docker had none to give.
//
// Each run labels its networks, and the containers on them, with its own id
// and its process. Two things then remove them. A watcher in a process of its
// own (test-networks-watcher.ts) sees the run's process end, by SIGKILL too,
// and removes what carries that run's id. Where the watcher was stopped as
// well, the next run's `open` sweeps: only networks, only with this label,
// only when their process is gone and nothing is attached. Neither goes by
// name.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { hostname } from 'node:os';
import { fileURLToPath } from 'node:url';

export const RUN = 'ops-astro.test-run';
const HOST = 'ops-astro.test-host';
const PROCESS = 'ops-astro.test-process';
const STARTED = 'ops-astro.test-process-started';

/** Another process under a reused number started at another time; clocks move by less. */
const SAME_START_MS = 60_000;

type Labels = Readonly<Record<string, string>>;

const docker = (args: readonly string[]) => {
  const done = spawnSync('docker', [...args], { encoding: 'utf8', timeout: 60_000 });
  return { ok: done.status === 0, out: done.stdout ?? '' };
};
const lines = (text: string): string[] => text.split('\n').filter((line) => line !== '');

/** When a process started, in ms; NaN when it cannot be read. */
function startOf(pid: number): number {
  const read = spawnSync('ps', ['-o', 'lstart=', '-p', String(pid)], {
    encoding: 'utf8',
    env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' },
  });
  return read.status === 0 ? Date.parse(`${read.stdout.trim()} UTC`) : Number.NaN;
}

/** True only when the process is known to be gone; anything unread counts as running. */
export function processGone(pid: number, started: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0 || !Number.isFinite(started)) return false;
  try {
    process.kill(pid, 0);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return true;
  }
  return Math.abs(startOf(pid) - started) > SAME_START_MS;
}

export interface Attached {
  readonly state: string;
  readonly run: string;
}

/** Whether the sweep may remove a network, from its labels and what is attached to it. */
export function mayRemove(
  labels: Labels,
  attached: readonly Attached[],
  gone: (pid: number, started: number) => boolean = processGone,
): boolean {
  const run = labels[RUN] ?? '';
  if (run === '' || labels[HOST] !== hostname()) return false;
  // A stopped container of the same run holds nothing; any other is in use.
  if (attached.some((one) => one.run !== run || !['exited', 'dead'].includes(one.state)))
    return false;
  return gone(Number(labels[PROCESS]), Number(labels[STARTED]));
}

/** What is attached to a network; undefined when Docker did not say. */
function attachedTo(network: string): Attached[] | undefined {
  const format = `{{.State}} {{.Label "${RUN}"}}`;
  const listed = docker(['ps', '--all', '--filter', `network=${network}`, '--format', format]);
  if (!listed.ok) return undefined;
  return lines(listed.out).map((line) => {
    const [state = '', run = ''] = line.split(' ');
    return { state, run };
  });
}

/** Removes the networks of runs that are gone, and returns their ids. */
export function sweepTestNetworks(): string[] {
  const listed = docker(['network', 'ls', '--quiet', '--no-trunc', '--filter', `label=${RUN}`]);
  return lines(listed.out).filter((id) => {
    const read = docker(['network', 'inspect', id, '--format', '{{json .Labels}}']);
    const attached = attachedTo(id);
    if (!read.ok || attached === undefined) return false;
    if (!mayRemove((JSON.parse(read.out) ?? {}) as Labels, attached)) return false;
    // Docker itself refuses while a running container is attached.
    return docker(['network', 'rm', id]).ok;
  });
}

/** Removes one run's own containers, then its networks. Says what it found and what is left. */
export function removeRun(id: string): { found: number; left: string[] } {
  const own = `label=${RUN}=${id}`;
  const list = (): { containers: string[]; networks: string[]; read: boolean } => {
    const containers = docker(['ps', '--all', '--quiet', '--no-trunc', '--filter', own]);
    const networks = docker(['network', 'ls', '--quiet', '--no-trunc', '--filter', own]);
    return {
      containers: lines(containers.out),
      networks: lines(networks.out),
      read: containers.ok && networks.ok,
    };
  };
  const { containers, networks } = list();
  if (containers.length > 0) docker(['rm', '--force', '--volumes', ...containers]);
  for (const network of networks) docker(['network', 'rm', network]);
  const after = list();
  return {
    found: containers.length + networks.length,
    left: after.read
      ? [
          ...after.containers.map((one) => `container ${one}`),
          ...after.networks.map((one) => `network ${one}`),
        ]
      : ['unknown: Docker did not answer'],
  };
}

export interface TestNetworks {
  /** The run's labels, for a network or a service in a compose file. */
  readonly labels: Labels;
  /** The same docker arguments, labelled where they make a network or a container. */
  labelled(args: readonly string[]): string[];
  /** Before the first network: sweeps for runs that are gone and starts this run's watcher. */
  open(): void;
  /** After the suite's own clean-up: removes what is left and ends the watcher. */
  close(): void;
}

export function testNetworks(): TestNetworks {
  const id = randomBytes(8).toString('hex');
  const started = startOf(process.pid);
  if (!Number.isFinite(started)) throw new Error('test networks: no start time for this process');
  const labels = {
    [RUN]: id,
    [HOST]: hostname(),
    [PROCESS]: String(process.pid),
    [STARTED]: String(started),
  };
  const flags = Object.entries(labels).flatMap(([key, value]) => ['--label', `${key}=${value}`]);
  let watcher: ChildProcess | undefined;
  return {
    labels,
    labelled(args) {
      const verb = args[0] === 'network' ? 1 : 0;
      const makes = args[verb] === 'create' || (verb === 0 && args[0] === 'run');
      return makes ? [...args.slice(0, verb + 1), ...flags, ...args.slice(verb + 1)] : [...args];
    },
    open() {
      sweepTestNetworks();
      const script = fileURLToPath(new URL('test-networks-watcher.ts', import.meta.url));
      // Its own session, so a signal to the run's group passes it by. Its input
      // is a pipe only this process holds: it closes when this process ends.
      watcher = spawn(process.execPath, [script, id], {
        detached: true,
        stdio: ['pipe', 'ignore', 'ignore'],
      });
      watcher.unref();
      (watcher.stdin as unknown as { unref(): void }).unref();
    },
    close() {
      const { left } = removeRun(id);
      // Told "done" only when nothing is left; else the watcher goes on trying.
      watcher?.stdin?.end(left.length === 0 ? 'done' : '');
      if (left.length > 0) throw new Error(`test networks: left behind ${left.join(', ')}`);
    },
  };
}
