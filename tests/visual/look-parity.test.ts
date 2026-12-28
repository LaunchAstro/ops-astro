// SPDX-License-Identifier: AGPL-3.0-only
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { LOOK_SCREENS, NOT_COMPARED, screensToCompare } from './look/index.ts';
import { serveApp } from './signed-in-app.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));

// The look probes of every screen (tests/visual/look/*.ts), held to the values
// pinned from the mockup. look.ts serves the app from source, draws it from the
// made-up reads and prints one line per probe, width and theme; a red line
// names the property and both values. One run per screen, each with a browser of
// its own, so each fits its own time limit beside the rest of the suite and a slow
// screen names itself. The app is served once, here, for all of them.
// A screen that holds a ticket's visual match carries that ticket's test name.
const NAMED: Readonly<Record<string, string>> = {
  freshness: "; C4 visual match: the freshness marker held to the mockup's #fresh marker",
};

const COMPARED = screensToCompare();

it('leaves out these five screens and no more, and compares every other one', () => {
  const five = ['board', 'client-board', 'frame', 'rail', 'shell'];
  const compared = new Set(COMPARED.map((screen) => screen.id));
  const left = LOOK_SCREENS.map((screen) => screen.id).filter((id) => !compared.has(id));
  expect(Object.keys(NOT_COMPARED).toSorted()).toEqual(five);
  expect(left.toSorted()).toEqual(five);
  expect(compared.has('freshness')).toBe(true);
});

it('takes a screen asked for by name, one of the five too, and refuses one it does not know', () => {
  expect(screensToCompare('dock').map((screen) => screen.id)).toEqual(['dock']);
  expect(screensToCompare('rail').map((screen) => screen.id)).toEqual(['rail']);
  expect(() => screensToCompare('no-such-screen')).toThrow('look: no screen no-such-screen');
});

let served: Awaited<ReturnType<typeof serveApp>> | undefined;
beforeAll(async () => {
  served = await serveApp();
}, 60_000);
afterAll(async () => {
  await served?.close();
});

interface Ran {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

/** One screen's run. Never `spawnSync`: this process serves the app the run draws. */
async function look(id: string, app: URL, out: string): Promise<Ran> {
  return await new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ['tests/visual/look.ts', '--app', app.href, '--screen', id, '--out', out],
      { cwd: root, timeout: 300_000, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (text: string) => (stdout += text));
    child.stderr.setEncoding('utf8').on('data', (text: string) => (stderr += text));
    child.on('error', reject);
    child.on('close', (status) => {
      resolve({ status, stdout, stderr });
    });
  });
}

it.each(COMPARED.map((screen) => [screen.id, NAMED[screen.id] ?? '']))(
  'the %s screen matches the pinned mockup on its look probes%s',
  async (id) => {
    if (served === undefined) throw new Error('the app is not served');
    const out = mkdtempSync(join(tmpdir(), `look-${id}-`));
    try {
      const run = await look(id, served.app, out);
      const red = run.stdout.split('\n').filter((line) => line.startsWith('red '));
      expect(red, run.stderr).toEqual([]);
      expect(run.status, run.stdout.slice(-2000) + run.stderr).toBe(0);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  },
  330_000,
);
