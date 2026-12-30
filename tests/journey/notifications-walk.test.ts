// SPDX-License-Identifier: AGPL-3.0-only
//
// The notifications walk, short of the walk itself: it refuses to start beside a setting that
// names production, it reads a mark as a screen reader says it, and it finds a word that reached
// somebody it should not have.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { comesTo, markIn, owedIn } from './notifications-walk-hands.ts';
import { holding } from './notifications-walk-others.ts';
import { pageOf } from './questionnaire-practice-report.ts';

const scratch = mkdtempSync(join(tmpdir(), 'notifications-walk-'));

const seesDot = async (): Promise<string | number> => await Promise.resolve('dot');

const answer = (path: string, text: string) => ({ path, status: 200, text });

afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

describe('the notifications walk', () => {
  it('stops at a hosted database before it starts anything, and never says its address', () => {
    const evidence = join(scratch, 'evidence');
    const run = spawnSync(
      process.execPath,
      ['tests/journey/notifications-walk-run.ts', '--evidence', evidence],
      {
        cwd: resolve(import.meta.dirname, '../..'),
        encoding: 'utf8',
        env: {
          PATH: process.env['PATH'] ?? '',
          DOCKER: '/usr/bin/false',
          DATABASE_URL: 'postgres://app:made-up-word@example.test:5432/postgres',
        },
      },
    );
    expect(run.status).toBe(2);
    expect(run.stdout).toContain('DATABASE_URL names an address that is not on this machine');
    expect(`${run.stdout}${run.stderr}`).not.toContain('made-up-word');
    expect(existsSync(evidence)).toBe(false);
  }, 30_000);

  it('calls its page by its own name', () => {
    const about = { title: 'Notifications walk', madeWith: 'Made-up people.' };
    const page = pageOf(
      [{ name: 'A step', status: 'pass', detail: '', pictures: [] }],
      'abc',
      'now',
      about,
    );
    expect(page).toContain('<h1>Notifications walk: pass</h1>');
    expect(page).not.toContain('questionnaire');
  });
});

describe('what the notifications walk reads', () => {
  it.each([
    ['launch-week', 'nothing'],
    ['launch-week, new messages', 'dot'],
    ['launch-week, 1 mention', 1],
    ['launch-week, 12 mentions', 12],
  ] as const)('reads the mark in "%s"', (label, mark) => {
    expect(markIn(label, 'launch-week')).toBe(mark);
  });

  it('knows no mark in words nobody chose', () => {
    expect(() => markIn('launch-week, 3 unread', 'launch-week')).toThrow('a mark nobody knows');
  });

  it("reads the bell's figure, and none as nought", () => {
    expect(owedIn('Open Notifications, 2 unread')).toBe(2);
    expect(owedIn('Close Notifications')).toBe(0);
  });

  it('says what was there when the wanted mark never came', async () => {
    await expect(comesTo(seesDot, 1, "the task's mark", 0.3)).rejects.toThrow(
      "the task's mark: wanted 1, there was dot",
    );
  });

  it('finds the answers that hold a word of the walk, each path once', () => {
    const heard = [
      answer('/inbox/read', '{"inbox":[]}'),
      answer('/chat/messages', 'Mia asks walk1234 1.'),
      answer('/chat/messages', 'Mia asks walk1234 2.'),
    ];
    expect(holding(heard, 'walk1234')).toStrictEqual(['/chat/messages']);
    expect(holding(heard, 'walk9999')).toStrictEqual([]);
  });
});
