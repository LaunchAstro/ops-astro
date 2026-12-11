// SPDX-License-Identifier: AGPL-3.0-only
import { getEventListeners } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { runCodex, UNKNOWN } from '../../apps/local-agent/codex.ts';
import { readSettings } from '../../apps/local-agent/settings.ts';
import { makeWorld, type World } from './world.ts';

let world: World | undefined;
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
function pids(): number[] {
  const w = world;
  if (w === undefined) return [];
  return ['wrapper.pid', 'descendant.pid'].flatMap((name) => {
    const file = join(w.codexHome, name);
    return existsSync(file) ? [Number(readFileSync(file, 'utf8'))] : [];
  });
}
afterEach(() => {
  for (const pid of pids()) if (alive(pid)) process.kill(pid, 'SIGKILL');
  world?.remove();
  world = undefined;
});

it.each(['deadline', 'abort', 'answer', 'malformed', 'oversized'])(
  'a call ending by %s leaves no process its wrapper started',
  async (mode) => {
    const w = makeWorld();
    world = w;
    w.knobs({ execWrapper: mode });
    const read = readSettings(
      {
        ...w.env,
        OPS_LOCAL_AGENT_CODEX_BIN: resolve(import.meta.dirname, 'exec-wrapper.fixture.mjs'),
      },
      w.userHome,
    );
    if (!read.ok) throw new Error(read.code);
    const controller = new AbortController();
    const signals = ['SIGINT', 'SIGTERM', 'exit'] as const;
    const before = signals.map((signal) => process.listenerCount(signal));
    const result = runCodex(
      { ...read.settings, timeoutMs: 2000 },
      'gpt-5',
      'Hello',
      controller.signal,
    );
    await expect.poll(() => pids().length, { timeout: 4000 }).toBe(2);
    if (mode === 'abort') controller.abort();
    expect(await result).toEqual(
      mode === 'answer' ? expect.objectContaining({ text: 'Done.' }) : UNKNOWN,
    );
    await expect.poll(() => pids().filter((pid) => alive(pid)), { timeout: 3000 }).toEqual([]);
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
    expect(signals.map((signal) => process.listenerCount(signal))).toEqual(before);
  },
  10_000,
);
