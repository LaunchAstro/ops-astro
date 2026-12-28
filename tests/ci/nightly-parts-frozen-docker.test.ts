// SPDX-License-Identifier: AGPL-3.0-only
// #3752: a Docker that starts no container is reported by name at the start of the
// night, and a part it stops is never reported as red.
import { describe, expect, it, vi } from 'vitest';

import { free, lines } from './nightly-parts-faults.fixture.ts';
import { ran, withNight } from './nightly-parts-night.fixture.ts';

vi.setConfig({ testTimeout: 30_000 });

const SETUP = '[nightly parts: setup red on main]';
const SUITE = '[nightly parts: tests/a.test.ts red on main]';
// A part that never ends, and is cut off at its limit.
const CUT_OFF = { hangPart: 'tests/a.test.ts#1/2', env: { NIGHTLY_PART_LIMIT: '20' } };

describe('a Docker that starts no container', () => {
  it('is reported before the history scan, which still runs, and no part does', () => {
    withNight({ docker: 'frozen' }, ({ status, log, calls, home }) => {
      expect(status, log).toBe(2);
      expect(calls).toContain(SETUP);
      expect(calls).toContain('DOCKER FROZEN');
      expect(calls.indexOf(SETUP)).toBeLessThan(calls.indexOf('SCAN content'));
      // Once: the second look finds the same and adds no second report.
      expect(calls.split(SETUP)).toHaveLength(2);
      expect(lines(calls, 'SCAN')).toEqual(['SCAN content', 'SCAN secrets']);
      expect(ran(calls)).toEqual([]);
      expect(log).not.toMatch(/NIGHTLY-PART(S)? (PASS|FAIL)/u);
      free(home);
    });
  });

  it('does not keep the parts from running once it has woken', () => {
    withNight({ docker: 'wakes' }, ({ status, log, calls }) => {
      expect(status, log).toBe(0);
      expect(calls).toContain(SETUP);
      expect(ran(calls)).toHaveLength(4);
    });
  });
});

describe('a Docker that stops during a part', () => {
  it('is named when the part has no verdict, and the part is not reported as red', () => {
    withNight(
      {
        docker: 'freezes',
        ...CUT_OFF,
      },
      ({ status, log, calls, home }) => {
        expect(status, log).toBe(2);
        expect(log).toContain('NIGHTLY-PART NOT COUNTED tests/a.test.ts#1/2');
        expect(log).toContain('setup failed: Docker stopped starting containers during');
        expect(calls).toContain(SETUP);
        expect(calls).not.toContain(SUITE);
        expect(ran(calls)).toHaveLength(1);
        free(home);
      },
    );
  });

  it.each([
    ['named a failed assertion', ''],
    ['failed with no assertion named', 'yes'],
  ])('never hides a part that %s: it is reported before the night stops', (_what, quiet) => {
    withNight(
      { docker: 'freezes', failPart: 'tests/a.test.ts#1/2', env: { NO_ASSERTION: quiet } },
      ({ status, log, calls, home }) => {
        expect(status, log).toBe(2);
        expect(log).toContain('NIGHTLY-PART FAIL tests/a.test.ts#1/2');
        expect(log).not.toContain('NOT COUNTED');
        expect(calls).toContain('Red parts: 1/2');
        // The next part finds no Postgres, and both are reported, the red one first.
        expect(log).toContain('setup failed: a Postgres for tests/a.test.ts#2/2');
        expect(calls.indexOf(SUITE)).toBeGreaterThan(-1);
        expect(calls.indexOf(SUITE)).toBeLessThan(calls.indexOf(SETUP));
        free(home);
      },
    );
  });

  it('is looked for after a part with no verdict: on a working Docker that part is red', () => {
    withNight(CUT_OFF, ({ status, log, calls }) => {
      expect(status, log).toBe(1);
      expect(calls).toContain(SUITE);
      // At the start, then after that part.
      expect(lines(calls, 'LOOK')).toHaveLength(2);
    });
  });
});
