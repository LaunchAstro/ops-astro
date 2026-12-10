// SPDX-License-Identifier: AGPL-3.0-only
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { LOCAL_GPT_PATH } from '../../packages/core-connectors/src/index.ts';
import { makeWorld, RUNNER_KEY, type World } from './world.ts';

let world: World | undefined;
let launcher: ChildProcess | undefined;
const pids: number[] = [];
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
afterEach(() => {
  if (launcher?.pid !== undefined && alive(launcher.pid)) launcher.kill('SIGKILL');
  for (const pid of pids.splice(0)) if (alive(pid)) process.kill(pid, 'SIGKILL');
  world?.remove();
  world = undefined;
  launcher = undefined;
});
const cases = ['main', 'stack'].flatMap((entry) =>
  (['SIGINT', 'SIGTERM'] as const).map((signal) => ({ entry, signal })),
);
it.each(cases)(
  '$entry stopped by $signal records the charge and frees its home',
  async ({ entry, signal }) => {
    const w = makeWorld();
    world = w;
    w.knobs({ execWrapper: 'wait' });
    const child = spawn(process.execPath, [`apps/local-agent/${entry}.ts`], {
      env: {
        ...w.env,
        OPS_LOCAL_AGENT_CODEX_BIN: resolve(import.meta.dirname, 'exec-wrapper.fixture.mjs'),
      },
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    launcher = child;
    const exited = once(child, 'exit');
    let output = '';
    child.stdout.on('data', (part: Buffer) => {
      output += part.toString('utf8');
    });
    await expect
      .poll(() => /http:\/\/127\.0\.0\.1:\d+/u.test(output), { timeout: 5000 })
      .toBe(true);
    const origin = /http:\/\/127\.0\.0\.1:\d+/u.exec(output)?.[0];
    const pending = fetch(`${origin}${LOCAL_GPT_PATH}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${RUNNER_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({ fields: { message: 'Hello' } }),
      signal: AbortSignal.timeout(8000),
    })
      .then(async (response) => await response.text())
      .catch(() => null);
    const files = ['wrapper.pid', 'descendant.pid'].map((name) => join(w.codexHome, name));
    await expect.poll(() => files.every((file) => existsSync(file)), { timeout: 5000 }).toBe(true);
    const owned = files.map((file) => Number(readFileSync(file, 'utf8')));
    pids.push(...owned);
    expect(w.ledger()).toMatchObject([{ inputTokens: 50_005, outputTokens: 0 }]);
    child.kill(signal);
    expect(await exited).toEqual([0, null]);
    await pending;
    await expect.poll(() => owned.filter((pid) => alive(pid)), { timeout: 3000 }).toEqual([]);
    expect(w.ledger()).toHaveLength(2);
    expect(w.ledger().at(-1)).toMatchObject({ inputTokens: 50_005, outputTokens: 0 });
    expect(existsSync(join(w.agentHome, 'runner.lock'))).toBe(false);
  },
  15_000,
);
