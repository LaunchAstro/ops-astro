// SPDX-License-Identifier: AGPL-3.0-only
//
// Doubles for the proxy-state tests: a daemon that holds the containers it
// made and answers each call as a test sets it, a store that can die between
// the daemon's create and the proxy's write, a pin list, and a clock. Every
// case runs against these doubles; the real daemon's crossings are CI's.

import {
  admitCandidateLoad,
  type Candidate,
  type CandidateBook,
  EMPTY_BOOK,
} from '../../packages/core-sandbox/src/candidate-book.ts';
import {
  type ContainerBook,
  EMPTY_CONTAINERS,
} from '../../packages/core-sandbox/src/container-book.ts';
import type { CreateShape } from '../../packages/core-sandbox/src/create-body.ts';
import type { SiteEntry } from '../../packages/core-sandbox/src/pin-list.ts';
import {
  type ProxyRecord,
  readProxyRecord,
  writeProxyRecord,
} from '../../packages/core-sandbox/src/proxy-record.ts';
import {
  type ProxyPorts,
  ProxyState,
  type StateOp,
} from '../../packages/core-sandbox/src/proxy-state.ts';
import { S1_OPENING, S2_OPENING } from '../../packages/core-sandbox/src/run-env.ts';

export const image = (c: string): string => `sha256:${c.repeat(64)}`;
/** Site p's accepted image, site s's candidate, the base and the probe. */
export const P: string = image('a');
export const C: string = image('c');
export const BASE: string = image('b');
export const PROBE: string = image('f');
const LOCK = image('1');
export const T0: number = 1_000_000;
/** S1's wall clock (B6) and P4 and P6's 30 s. */
export const S1_WALL: number = 120_000;
export const GRACE: number = 30_000;

export const env = (site: string): string[] => [...S1_OPENING, `PUBLIC_SITE=${site}`];
export const making = (attempt = 1): SiteEntry => ({
  lockfile: LOCK,
  image: '',
  attempt,
  commit: 'e'.repeat(40),
  env: env('s'),
});
export const pinnedEntry = (id: string, site: string, attempt = 1): SiteEntry => ({
  lockfile: LOCK,
  image: id,
  attempt,
  commit: '',
  env: env(site),
});
/** Site p pinned to P (accepted) and site s making its pin. */
export const SITES: Record<string, SiteEntry> = { p: pinnedEntry(P, 'p'), s: making() };

export function pinList(sites: Record<string, SiteEntry> = SITES): Uint8Array {
  return new TextEncoder().encode(
    JSON.stringify({
      probe: { image: PROBE },
      base: { 'linux/amd64': { image: BASE, env: S2_OPENING } },
      sites,
    }),
  );
}

/** P accepted for site p, and C loaded as site s's candidate. */
export function seededBook(sites: Record<string, SiteEntry> = SITES): CandidateBook {
  const load = admitCandidateLoad(EMPTY_BOOK, new Map(Object.entries(sites)), 's', C);
  if (!load.ok) throw new Error('load refused');
  return { ...load.book, accepted: [{ site: 'p', id: P, lockfile: LOCK, attempt: 1 }] };
}
export const seeded = (containers: ContainerBook = EMPTY_CONTAINERS): Uint8Array =>
  writeProxyRecord({ candidates: seededBook(), containers });

export const s1 = (site: string): CreateShape => ({ runClass: 'site.build', env: env(site) });
export const S2: CreateShape = { runClass: 'site.prepare', env: S2_OPENING };
export const create = (id: string, shape: CreateShape = s1('s')): StateOp => ({
  kind: 'create',
  shape,
  image: id,
});
export const op = (
  kind: 'start' | 'wait' | 'kill' | 'delete' | 'inspect',
  id: string,
): StateOp => ({
  kind,
  id,
});
export const refused = (why: string): object => ({ ok: false, reason: 'proxy refused', why });
export const UNAVAILABLE: object = { ok: false, reason: 'unavailable', why: 'sweep' };

type Reply = { readonly status: number; readonly body: Uint8Array };
const reply = (status: number, value?: unknown): Reply => ({
  status,
  body: value === undefined ? new Uint8Array() : new TextEncoder().encode(JSON.stringify(value)),
});
export const containerId = (n: number): string => String(n).padStart(64, '0');

/** What the doubles answer, set by each test; the daemon logs each call. */
export type World = {
  readonly held: Set<string>;
  readonly calls: string[];
  /** Starts applied before a held or lost response. */
  readonly started: Set<string>;
  /** The store's bytes; the store dies on its next write while `crash` is set. */
  stored: Uint8Array | null;
  crash: boolean;
  /** The store dies at the first write after the daemon's next create. */
  crashAfterCreate: boolean;
  pins: Uint8Array;
  now: number;
  made: number;
  /** A broken list leaves every sweep failing. */
  listBroken: boolean;
  /** A status that overrides the daemon's own answer to `info` or to a forwarded operation. */
  readonly answer: Partial<Record<'info' | StateOp['kind'], number>>;
  /** The created `Id` the daemon sends back is malformed. */
  badCreate: boolean;
  waitCode: number;
  /** Daemon calls (`list`, `info` or a forwarded kind) that throw, as a reset socket does. */
  readonly throws: Set<string>;
  /** Holds the next forwarded operation of each kind, store `write`, `pins` read or applied start reply, until released. */
  readonly holds: Map<string, Promise<void>>;
};

export function world(stored: Uint8Array | null = seeded()): World {
  return {
    held: new Set(),
    calls: [],
    started: new Set(),
    stored,
    crash: false,
    crashAfterCreate: false,
    pins: pinList(),
    now: T0,
    made: 0,
    listBroken: false,
    answer: {},
    badCreate: false,
    waitCode: 0,
    throws: new Set(),
    holds: new Map(),
  };
}

function removeAnswer(w: World, id: string): Reply {
  return reply(w.held.delete(id) ? 204 : 404);
}

/** Apply a start before holding or losing its response, as a real daemon does. */
async function startAnswer(w: World, id: string): Promise<Reply> {
  if (!w.held.has(id)) return reply(404);
  w.started.add(id);
  const applied = w.holds.get('start-applied');
  w.holds.delete('start-applied');
  await applied;
  if (w.throws.has('start-reply')) throw new Error('reply lost after start');
  return reply(204);
}

/** The daemon double: it answers from `w` and logs each call. */
function daemon(w: World): ProxyPorts['daemon'] {
  return {
    list: () => {
      w.calls.push('list');
      if (w.throws.has('list')) return Promise.reject(new Error('socket reset'));
      if (w.listBroken) return Promise.resolve(reply(200, [{ Id: 'x' }]));
      return Promise.resolve(
        reply(
          200,
          [...w.held].map((Id) => ({ Id })),
        ),
      );
    },
    remove: (id) => {
      w.calls.push('remove');
      return Promise.resolve(removeAnswer(w, id));
    },
    info: () => {
      w.calls.push('info');
      if (w.throws.has('info')) return Promise.reject(new Error('socket reset'));
      return Promise.resolve(reply(w.answer['info'] ?? 200, { Containers: w.held.size }));
    },
    forward: async (step) => {
      w.calls.push(step.kind);
      const held = w.holds.get(step.kind);
      w.holds.delete(step.kind);
      await held;
      if (w.throws.has(step.kind)) throw new Error('socket reset');
      const status = w.answer[step.kind];
      if (status !== undefined) return reply(status, { StatusCode: w.waitCode });
      if (step.kind === 'create') {
        w.made += 1;
        const id = containerId(w.made);
        w.held.add(id);
        if (w.crashAfterCreate) w.crash = true;
        return reply(201, { Id: w.badCreate ? id.slice(1) : id, Warnings: [] });
      }
      if (step.kind === 'delete') return removeAnswer(w, step.id);
      if (step.kind === 'start') return await startAnswer(w, step.id);
      if (step.kind === 'kill') return reply(204);
      if (step.kind === 'wait') return reply(200, { StatusCode: w.waitCode });
      return reply(200, {});
    },
  };
}

export function ports(w: World): ProxyPorts {
  return {
    store: {
      read: () => Promise.resolve(w.stored),
      write: async (bytes) => {
        const held = w.holds.get('write');
        w.holds.delete('write');
        await held;
        if (w.crash) throw new Error('the store died');
        w.stored = bytes;
      },
    },
    pins: async () => {
      const held = w.holds.get('pins');
      w.holds.delete('pins');
      await held;
      return w.pins;
    },
    now: () => w.now,
    daemon: daemon(w),
  };
}

export async function opened(w: World): Promise<ProxyState> {
  const open = await ProxyState.open(ports(w));
  if (!open.ok) throw new Error(`open refused: ${open.why}`);
  return open.state;
}

/** The record the store holds now. */
export function record(w: World): ProxyRecord {
  const read = w.stored === null ? null : readProxyRecord(w.stored);
  if (read === null || !read.ok) throw new Error('no record');
  return read.record;
}
export const candidateOf = (w: World): Candidate | undefined =>
  record(w).candidates.candidates.at(-1);
/** Holds the next forwarded `kind` (or store `write`, or `pins` read) until the returned function is called. */
export function hold(w: World, kind: string): () => void {
  const gate = { open: (): void => undefined };
  w.holds.set(
    kind,
    new Promise((resolve) => {
      gate.open = resolve;
    }),
  );
  return () => gate.open();
}
/** Lets every pending promise step run: no clock, so a race's order is the test's. */
export const settle = (): Promise<void> =>
  new Promise((resolve) => {
    setImmediate(resolve);
  });
export const heldId = (w: World): string | null => record(w).containers.container?.id ?? null;
