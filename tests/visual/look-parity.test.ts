// SPDX-License-Identifier: AGPL-3.0-only
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { LOOK_SCREENS } from './look/index.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));

// The look probes of every screen (tests/visual/look/*.ts), held to the values
// pinned from the mockup. look.ts serves the app from source, draws it from the
// made-up reads and prints one line per probe, width and theme; a red line
// names the property and both values. One run per screen, so each fits its own
// time limit beside the rest of the suite and a slow screen names itself.
// A screen that holds a ticket's visual match carries that ticket's test name.
const NAMED: Readonly<Record<string, string>> = {
  freshness: "; C4 visual match: the freshness marker held to the mockup's #fresh marker",
};

// Screens no longer held to the mockup, each with why. The app moved away from
// it on purpose, so a red there named no fault. Their probes stay in look/.
const CHANGED = "the app was changed on purpose, #3408; owner's word 25 December";
const NOT_COMPARED: Readonly<Record<string, string>> = {
  shell: CHANGED,
  rail: CHANGED,
  board: CHANGED,
  'client-board': CHANGED,
  frame: CHANGED,
};
const COMPARED = LOOK_SCREENS.filter((screen) => !Object.hasOwn(NOT_COMPARED, screen.id));

it('leaves out these five screens and no more, and compares every other one', () => {
  const five = ['board', 'client-board', 'frame', 'rail', 'shell'];
  const compared = new Set(COMPARED.map((screen) => screen.id));
  const left = LOOK_SCREENS.map((screen) => screen.id).filter((id) => !compared.has(id));
  expect(Object.keys(NOT_COMPARED).toSorted()).toEqual(five);
  expect(left.toSorted()).toEqual(five);
  expect(compared.has('freshness')).toBe(true);
});

it.each(COMPARED.map((screen) => [screen.id, NAMED[screen.id] ?? '']))(
  'the %s screen matches the pinned mockup on its look probes%s',
  (id) => {
    const out = mkdtempSync(join(tmpdir(), `look-${id}-`));
    try {
      const run = spawnSync(
        process.execPath,
        ['tests/visual/look.ts', '--screen', id, '--out', out],
        {
          cwd: root,
          encoding: 'utf8',
          timeout: 300_000,
        },
      );
      const red = run.stdout.split('\n').filter((line) => line.startsWith('red '));
      expect(red, run.stderr).toEqual([]);
      expect(run.status, run.stdout.slice(-2000) + run.stderr).toBe(0);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  },
  330_000,
);
