// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';

const cli = new URL('../../scripts/repo-map.mjs', import.meta.url).pathname;
const OUT = 'docs/map/status.md';
const R = 'example/product';

const map = {
  schema: 'repo-map/1',
  shared: ['docs/**'],
  sections: [
    { id: 'done', title: 'Done part', does: 'x', paths: ['a/**'] },
    { id: 'half', title: 'Half part', does: 'x', paths: ['b/**'] },
    { id: 'none', title: 'Unstarted part', does: 'x', paths: ['c/**'] },
    { id: 'empty', title: 'No tickets', does: 'x', paths: ['d/**'] },
    { id: 'gone', title: 'Not in the snapshot', does: 'x', paths: ['e/**'] },
  ],
};
const bug = (n, state) => ({ key: `${R}#${n}`, state, title: 'private title text' });
const snapshot = {
  schema: 'work-map/4',
  generatedAt: '2026-12-22T03:22:21.279Z',
  ticketProgress: {
    complete: true,
    byNode: {
      done: { completed: 4, total: 4 },
      half: { completed: 2, total: 5 },
      none: { completed: 0, total: 3 },
      empty: { completed: 0, total: 0 },
    },
    bugs: {
      byNode: {
        half: {
          tickets: [
            bug(11, 'OPEN'),
            bug(12, 'OPEN'),
            bug(13, 'CLOSED'),
            bug(14, 'OPEN'),
            bug(16, 'OPEN'),
            bug(19, 'OPEN'),
            bug(21, 'CLOSED'),
          ],
        },
        none: {
          tickets: [
            bug(15, 'OPEN'),
            bug(9, 'OPEN'),
            bug(17, 'OPEN'),
            bug(18, 'OPEN'),
            bug(20, 'OPEN'),
          ],
        },
      },
    },
  },
  ticketClassification: {
    [`${R}#11`]: 'major',
    [`${R}#12`]: 'minor',
    [`${R}#13`]: 'major',
    [`${R}#14`]: 'major',
    [`${R}#15`]: 'major',
    [`${R}#9`]: 'major',
    [`${R}#16`]: 'bug',
    [`${R}#17`]: 'unknown',
    [`${R}#18`]: 'minor',
    [`${R}#19`]: 'minor',
    [`${R}#20`]: 'bug',
    [`${R}#21`]: 'bug',
  },
};
const cache = {
  issues: {
    [`${R}#14`]: { labels: ['severity:major', 'sensitive'] },
    [`${R}#15`]: { labels: ['security'] },
    [`${R}#11`]: { labels: ['bug'] },
    [`${R}#19`]: { labels: ['security'] },
    [`${R}#20`]: { labels: ['bug', 'sensitive'] },
  },
};

function repo(t, snap = snapshot) {
  const root = mkdtempSync(join(tmpdir(), 'cf-repo-map-status-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const put = (path, text) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  execFileSync('git', ['-C', root, 'init', '-q']);
  put('docs/map/sections.json', JSON.stringify(map));
  put('in/snapshot.json', JSON.stringify(snap));
  put('in/work-cache.json', JSON.stringify(cache));
  return root;
}

const status = (root, ...extra) =>
  spawnSync(
    process.execPath,
    [
      cli,
      'status',
      '--snapshot',
      join(root, 'in/snapshot.json'),
      '--cache',
      join(root, 'in/work-cache.json'),
      ...extra,
      '--root',
      root,
    ],
    { encoding: 'utf8' },
  );

test('each section gets its state from the done and total ticket counts', (t) => {
  const root = repo(t);
  const r = status(root);
  assert.equal(r.status, 0, r.stderr);
  const text = readFileSync(join(root, OUT), 'utf8');
  assert.match(text, /^\| done \| Done part \| built \| 4 of 4 \|/mu);
  assert.match(text, /^\| half \| Half part \| partial \| 2 of 5 \|/mu);
  assert.match(text, /^\| none \| Unstarted part \| not started \| 0 of 3 \|/mu);
  assert.match(text, /^\| empty \| No tickets \| not started \| 0 of 0 \|/mu);
  assert.match(text, /^\| gone \| Not in the snapshot \| unknown \| no data \|/mu);
  assert.match(text, /2026-12-22T03:22:21\.279Z/u);
});

test('each section lists its open major and minor bugs and counts the unrated ones', (t) => {
  const root = repo(t);
  const r = status(root);
  assert.equal(r.status, 0, r.stderr);
  const text = readFileSync(join(root, OUT), 'utf8');
  assert.match(
    text,
    /^\| Section \| Title \| State \| Tickets done \| Open major bugs \| Open minor bugs \| Open unrated bugs \|$/mu,
  );
  assert.match(text, /^\| done \| Done part \| built \| 4 of 4 \| none \| none \| 0 \|$/mu);
  assert.match(text, /^\| half \| Half part \| partial \| 2 of 5 \| #11 \| #12 \| 1 \|$/mu);
  assert.match(text, /^\| none \| Unstarted part \| not started \| 0 of 3 \| #9 \| #18 \| 1 \|$/mu);
  assert.match(text, /^\| empty \| No tickets \| not started \| 0 of 0 \| none \| none \| 0 \|$/mu);
  assert.match(
    text,
    /^\| gone \| Not in the snapshot \| unknown \| no data \| none \| none \| 0 \|$/mu,
  );
});

test('closed and security-labelled bugs never appear or count, nor any ticket title', (t) => {
  const root = repo(t);
  status(root);
  const text = readFileSync(join(root, OUT), 'utf8');
  for (const n of ['#13', '#14', '#15', '#16', '#17', '#19', '#20', '#21'])
    assert.doesNotMatch(text, new RegExp(`${n}\\b`, 'u'));
  assert.doesNotMatch(text, /private title text/u);
});

test('an incomplete Sync is refused and the file is left alone', (t) => {
  const root = repo(t, {
    ...snapshot,
    ticketProgress: { ...snapshot.ticketProgress, complete: false },
  });
  const r = status(root);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /not complete/u);
  assert.throws(() => readFileSync(join(root, OUT), 'utf8'));
});

test('two runs write identical bytes', (t) => {
  const root = repo(t);
  status(root);
  const first = readFileSync(join(root, OUT), 'utf8');
  status(root);
  assert.equal(readFileSync(join(root, OUT), 'utf8'), first);
});

test('missing inputs are errors', (t) => {
  const root = repo(t);
  const r = spawnSync(process.execPath, [cli, 'status', '--root', root], { encoding: 'utf8' });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /--snapshot/u);
});
