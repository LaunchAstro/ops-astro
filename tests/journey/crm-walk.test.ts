// SPDX-License-Identifier: AGPL-3.0-only
//
// The client pages' walk, short of the walk itself: it refuses to start beside a setting that
// names production, it counts what a browser asked and about whom, it knows how many reads are too
// many, and it finds a word that reached somebody it should not have.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { BrowserContext } from 'playwright';
import { afterAll, describe, expect, it } from 'vitest';
import { comesTo, Ears, holding, mostReads } from './crm-walk-hands.ts';

const scratch = mkdtempSync(join(tmpdir(), 'crm-walk-'));

const nothing = async (): Promise<number> => await Promise.resolve(0);

const answer = (path: string, text: string) => ({ path, status: 200, text });

const asked = (path: string, body: string | null, method = 'POST') => ({
  method: () => method,
  url: () => `http://127.0.0.1:1${path}`,
  postData: () => body,
});

const answered = (path: string, text: Promise<string>, type = 'application/json') => ({
  url: () => `http://127.0.0.1:1${path}`,
  headers: () => ({ 'content-type': type }),
  status: () => 200,
  text: async () => await text,
});

/** Ears on a browser that asks and answers only what a case tells it. */
const listening = () => {
  const hearers = new Map<string, (heard: unknown) => void>();
  const context = {
    on: (name: string, hear: (heard: unknown) => void) => hearers.set(name, hear),
  };
  const ears = new Ears(context as unknown as BrowserContext);
  return { ears, tell: (name: string, heard: unknown) => hearers.get(name)?.(heard) };
};

afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

describe('the client pages walk', () => {
  it('stops at a hosted database before it starts anything, and never says its address', () => {
    const evidence = join(scratch, 'evidence');
    const run = spawnSync(
      process.execPath,
      ['tests/journey/crm-walk-run.ts', '--evidence', evidence],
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

  it('allows one read for each change beside the 30 second one, and no more', () => {
    expect(mostReads(5, 0)).toBe(1);
    expect(mostReads(5, 1)).toBe(2);
    expect(mostReads(61, 2)).toBe(5);
  });

  it('finds the answers that hold a word of the walk, each path once', () => {
    const heard = [
      answer('/client/board', '{"clients":[]}'),
      answer('/record/get', 'Casey walk1234 1.'),
      answer('/record/get', 'Casey walk1234 2.'),
    ];
    expect(holding(heard, 'walk1234')).toStrictEqual(['/record/get']);
    expect(holding(heard, 'walk9999')).toStrictEqual([]);
  });

  it('says what was there when the wanted never came', async () => {
    await expect(comesTo(nothing, 1, 'rows', 0.3)).rejects.toThrow('rows: wanted 1, there was 0');
  });
});

describe('what a browser in the client pages walk asked and heard', () => {
  it('counts a command by its own name and by the client it names', () => {
    const { ears, tell } = listening();
    tell('request', asked('/api/b/alpha/task/todos', '{"client":"one"}'));
    tell('request', asked('/api/b/alpha/task/todos', '{}'));
    tell('request', asked('/api/b/alpha/task/todos', null, 'GET'));
    tell('request', asked('/api/b/alpha/record/get', '{"recordId":"one"}'));
    expect(ears.asked('task.todos')).toBe(2);
    expect(ears.asked('task.todos', 'one')).toBe(1);
    expect(ears.asked('onboarding.read')).toBe(0);
  });

  it('keeps answers in their order, and leaves out the live stream and an unread one', async () => {
    const { ears, tell } = listening();
    tell('response', answered('/api/b/alpha/record/get', Promise.resolve('first')));
    tell('response', answered('/style.css', Promise.resolve('no answer')));
    const live = 'text/event-stream; charset=utf-8';
    tell('response', answered('/api/b/alpha/live', Promise.resolve('endless'), live));
    tell('response', answered('/api/b/alpha/team/list', Promise.reject(new Error('left'))));
    tell('response', answered('/api/b/alpha/client/board', Promise.resolve('second')));
    expect(ears.answers).toBe(3);
    expect((await ears.heard()).map(({ text }) => text)).toStrictEqual(['first', 'second']);
    expect((await ears.heard(1)).map(({ text }) => text)).toStrictEqual(['second']);
  });
});
