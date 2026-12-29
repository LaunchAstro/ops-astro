// SPDX-License-Identifier: AGPL-3.0-only
//
// A red nightly told nobody (#4021). nightly-results.yml keeps one ticket: a red opens it or adds
// to it, and green again says so there. The step's own script runs here against a made-up `gh`
// that answers from a file and records what is posted.

import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { read, ROOT } from './merge-group-repo.ts';

type Job = {
  permissions?: unknown;
  steps: { uses?: string; run?: string; env?: Record<string, string> }[];
};
type Workflow = {
  on: Record<string, unknown> & { schedule?: { cron: string }[] };
  permissions?: unknown;
  jobs: Record<string, Job>;
};
const WORKFLOWS = '.github/workflows';
const SELF = 'nightly-results.yml';
const load = (file: string) => parse(read(`${WORKFLOWS}/${file}`)) as Workflow;
const step = load(SELF).jobs['report']?.steps[0];
const NIGHTLIES = step?.env?.['NIGHTLIES']?.split(' ') ?? [];
const TITLE = step?.env?.['TITLE'] ?? '';
const BOT = 'github-actions[bot]';

type Night = { conclusion: string; hoursAgo?: number } | 'unreadable' | 'none';
type Issue = { number: number; title: string; user: string; comments: [string, string][] };

const GH = `#!/usr/bin/env node
const fs = require('node:fs');
const { WORLD } = process.env;
const world = JSON.parse(fs.readFileSync(WORLD, 'utf8'));
const args = process.argv.slice(2);
const flag = (name) => args[args.indexOf(name) + 1];
if (args[0] === 'issue') {
  const number = args[1] === 'comment' ? Number(args[2]) : 900;
  world.posted.push({ call: args[1], number, body: flag('--body') });
  if (args[1] === 'create')
    world.issues.push({ number, title: flag('--title'), user: '${BOT}', comments: [] });
  else world.issues.find((i) => i.number === number).comments.push(['${BOT}', flag('--body')]);
  fs.writeFileSync(process.env.WORLD, JSON.stringify(world));
} else {
  const url = new URL(args.at(-1), 'https://example.invalid/');
  const nightly = /workflows\\/(.+)\\.yml\\/runs$/.exec(url.pathname)?.[1];
  const comments = /issues\\/(\\d+)\\/comments$/.exec(url.pathname)?.[1];
  if (nightly !== undefined) {
    if (url.searchParams.get('event') !== 'schedule' || url.searchParams.get('branch') !== 'main') process.exit(2);
    const night = world.nights[nightly] ?? { conclusion: 'success' };
    if (night === 'unreadable') { console.log('{"message":"Not Found"}'); process.exit(1); }
    const created_at = new Date(Date.now() - (night.hoursAgo ?? 5) * 3600000).toISOString().replace(/\\.\\d+/, '');
    const run = { id: 77, conclusion: night.conclusion, created_at, display_title: 'PRIVATE TITLE', actor: { login: 'a-person' } };
    console.log(JSON.stringify({ workflow_runs: night === 'none' ? [] : [run] }));
  } else if (comments !== undefined) {
    const { comments: all } = world.issues.find((i) => i.number === Number(comments));
    console.log(JSON.stringify([all.map(([login, body]) => ({ user: { login }, body }))]));
  } else {
    const mine = world.issues.filter((i) => i.user === url.searchParams.get('creator'));
    console.log(JSON.stringify([[], mine.map(({ number, title }) => ({ number, title }))]));
  }
}
`;

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A made-up repository; `day` runs the step once and gives what that run posted. */
function repository(issues: Issue[] = []) {
  const dir = mkdtempSync(join(tmpdir(), 'nightly-results-'));
  made.push(dir);
  mkdirSync(join(dir, 'bin'));
  writeFileSync(join(dir, 'bin/gh'), GH, { mode: 0o755 });
  const file = join(dir, 'world.json');
  let open = issues;
  return (nights: Record<string, Night> = {}) => {
    writeFileSync(file, JSON.stringify({ nights, issues: open, posted: [] }));
    const run = spawnSync('bash', ['--noprofile', '--norc', '-c', step?.run ?? 'exit 9'], {
      cwd: dir,
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${join(dir, 'bin')}:${process.env['PATH'] ?? ''}`,
        WORLD: file,
        GH_REPO: 'made-up/repository',
        RUNS_URL: 'https://example.invalid/runs',
        TITLE,
        NIGHTLIES: NIGHTLIES.join(' '),
      },
    });
    expect(run.status, run.stderr).toBe(0);
    const world = JSON.parse(readFileSync(file, 'utf8')) as {
      issues: Issue[];
      posted: { call: string; number: number; body: string }[];
    };
    open = world.issues;
    return world.posted;
  };
}
const RED = { 'visual-drift-nightly': { conclusion: 'failure' } } as const;

describe('nightly results', () => {
  it('a red opens one ticket, a second red adds to it, and green says so there once', () => {
    const day = repository();
    const first = day(RED);
    expect(first.map((p) => p.call)).toStrictEqual(['create']);
    expect(first[0]?.body).toMatch(/^RED\n/u);
    expect(first[0]?.body).toContain(
      '- RED visual-drift-nightly: failure, https://example.invalid/runs/77\n',
    );
    expect(first[0]?.body).toContain('- GREEN codeql: success,');
    expect(day(RED)).toMatchObject([{ call: 'comment', number: 900 }]);
    const green = day();
    expect(green).toMatchObject([{ call: 'comment', number: 900 }]);
    expect(green[0]?.body).toMatch(/^GREEN\n/u);
    expect(day()).toStrictEqual([]);
    expect(day(RED)).toMatchObject([{ call: 'comment', number: 900 }]);
  });

  it('green with no ticket open posts nothing', () => {
    expect(repository()()).toStrictEqual([]);
  });

  it.each<[string, Night, string]>([
    ['cancelled at its limit', { conclusion: 'cancelled' }, ': cancelled, '],
    ['green, but 3 days ago', { conclusion: 'success', hoursAgo: 72 }, 'no finished night since'],
    ['green, but 23 hours ago', { conclusion: 'success', hoursAgo: 23 }, 'no finished night since'],
    ['never finished', 'none', 'no finished night could be read'],
    ['not readable', 'unreadable', 'no finished night could be read'],
  ])('a nightly %s is red', (_name, night, words) => {
    const [posted] = repository()({ codeql: night });
    expect(posted?.call).toBe('create');
    expect(posted?.body).toContain('- RED codeql');
    expect(posted?.body).toContain(words);
  });

  it('a nightly green 13 hours ago is green', () => {
    expect(repository()({ codeql: { conclusion: 'success', hoursAgo: 13 } })).toStrictEqual([]);
  });
});

describe('nightly results: whose ticket it is, and what it may read', () => {
  it('a ticket or a comment by anyone else is not taken for its own', () => {
    const stranger = { number: 5, title: TITLE, user: 'someone', comments: [] };
    expect(repository([stranger])(RED).map((p) => p.call)).toStrictEqual(['create']);
    const own: Issue = { number: 6, title: TITLE, user: BOT, comments: [['someone', 'GREEN']] };
    expect(repository([own])()).toMatchObject([{ call: 'comment', number: 6 }]);
  });

  it('the text holds no run title and no person', () => {
    const [posted] = repository()(RED);
    expect(posted?.body).not.toMatch(/PRIVATE TITLE|a-person|@/u);
  });

  it('reads every workflow that runs each day, but itself', () => {
    const daily = readdirSync(join(ROOT, WORKFLOWS))
      .filter((file) => file.endsWith('.yml') && file !== SELF)
      .filter((file) =>
        (load(file).on.schedule ?? []).some(({ cron }) => /^\d+ \d+ \* \* \*$/u.test(cron)),
      )
      .map((file) => file.replace(/\.yml$/u, ''));
    expect(NIGHTLIES.toSorted()).toStrictEqual(daily.toSorted());
  });

  it('may read runs and write tickets, holds no secret and checks out nothing', () => {
    const workflow = load(SELF);
    expect(Object.keys(workflow.on)).toStrictEqual(['schedule', 'workflow_dispatch']);
    expect(workflow.permissions).toStrictEqual({});
    expect(Object.keys(workflow.jobs)).toStrictEqual(['report']);
    const job = workflow.jobs['report'];
    expect(job?.permissions).toStrictEqual({ actions: 'read', issues: 'write' });
    expect(job?.steps).toHaveLength(1);
    expect(step?.uses).toBeUndefined();
    expect(step?.run).not.toContain('${{');
    expect(read(`${WORKFLOWS}/${SELF}`)).not.toContain('secrets.');
  });
});
