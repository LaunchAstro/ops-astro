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

const PUBLIC = 'example/tool';
const PRIVATE = 'example/plans';

const map = {
  schema: 'repo-map/1',
  repositories: [R, PUBLIC],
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
const work = bug;
// GitHub's own blocked-by links, as the Sync's cache keeps them.
const by = (...links) =>
  links.map(([key, state]) => ({ key, state, title: 'private title text', url: 'x' }));
const snapshot = {
  schema: 'work-map/4',
  generatedAt: '2026-12-22T03:22:21.279Z',
  ticketProgress: {
    complete: true,
    byNode: {
      done: { completed: 4, total: 4, tickets: [work(30, 'CLOSED')] },
      half: {
        completed: 2,
        total: 5,
        tickets: [work(31, 'OPEN'), work(32, 'OPEN'), work(33, 'OPEN'), work(34, 'OPEN')],
      },
      none: {
        completed: 0,
        total: 3,
        tickets: [work(35, 'OPEN'), { ...work(7, 'OPEN'), key: `${PRIVATE}#7` }],
      },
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
            { ...bug(50, 'OPEN'), key: `${PRIVATE}#50` },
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
    [`${PRIVATE}#50`]: 'major',
  },
};
const cache = {
  issues: {
    [`${R}#14`]: { labels: ['severity:major', 'sensitive'] },
    [`${R}#15`]: { labels: ['security'] },
    [`${R}#11`]: { labels: ['bug'] },
    [`${R}#19`]: { labels: ['security'] },
    [`${R}#20`]: { labels: ['bug', 'sensitive'] },
    [`${R}#30`]: { labels: [], blockedBy: by([`${R}#31`, 'OPEN']) },
    [`${R}#31`]: {
      labels: [],
      blockedBy: by(
        [`${R}#102`, 'OPEN'],
        [`${R}#40`, 'OPEN'],
        [`${PUBLIC}#4`, 'OPEN'],
        [`${PRIVATE}#8`, 'OPEN'],
        [`${R}#30`, 'CLOSED'],
      ),
    },
    [`${R}#32`]: { labels: [], blockedBy: by([`${R}#30`, 'CLOSED']) },
    [`${R}#33`]: { labels: ['sensitive'], blockedBy: by([`${R}#103`, 'OPEN']) },
    [`${R}#34`]: { labels: [], blockedBy: by([`${R}#104`, 'OPEN']), contextComplete: false },
    [`${R}#35`]: { labels: [], blockedBy: [] },
    [`${R}#9`]: { labels: ['bug'], blockedBy: by([`${R}#36`, 'OPEN']) },
    [`${R}#40`]: { labels: ['sensitive'], state: 'OPEN', blockedBy: [] },
    [`${R}#36`]: { labels: [], state: 'CLOSED', blockedBy: [] },
    [`${PRIVATE}#7`]: { labels: [], blockedBy: by([`${R}#31`, 'OPEN']) },
  },
};

function repo(t, snap = snapshot, sections = map) {
  const root = mkdtempSync(join(tmpdir(), 'cf-repo-map-status-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const put = (path, text) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  execFileSync('git', ['-C', root, 'init', '-q']);
  put('docs/map/sections.json', JSON.stringify(sections));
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
  assert.match(
    text,
    /^\| none \| Unstarted part \| not started \| 0 of 3 \| #9, 1 in a private repository \| #18 \| 1 \|$/mu,
  );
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

const blocked = (root) => {
  const text = readFileSync(join(root, OUT), 'utf8');
  const at = text.indexOf('## Blocked tickets');
  assert.notEqual(at, -1, 'the file has a Blocked tickets part');
  return text.slice(at).split('\n');
};

test('each section lists its open blocked tickets and the open tickets that block them', (t) => {
  const root = repo(t);
  const r = status(root);
  assert.equal(r.status, 0, r.stderr);
  const got = blocked(root);
  // An open blocker by number, one in another public repository in full, a closed one left out.
  assert.ok(
    got.includes('- #31 waits on #40, #102, example/tool#4, 1 in a private repository'),
    got.join('\n'),
  );
  // #32's only blocker is closed, #35 has none, #30 is closed itself, and #9's blocker has closed
  // since the link was read.
  for (const n of [30, 32, 35, 9])
    assert.ok(!got.some((l) => l.startsWith(`- #${n}`)), `#${n} is not blocked`);
  assert.deepEqual(
    got.filter((l) => l.startsWith('### ')),
    ['### half', '### none'],
  );
});

test('a security ticket, or one not read in full, is listed by number alone', (t) => {
  const root = repo(t);
  status(root);
  const got = blocked(root);
  assert.ok(got.includes('- #33'), got.join('\n'));
  assert.ok(got.includes('- #34'), got.join('\n'));
  assert.ok(!got.some((l) => /#103|#104|security|sensitive/u.test(l)), got.join('\n'));
});

test('a private repository is counted and never named', (t) => {
  const root = repo(t);
  status(root);
  const got = blocked(root);
  assert.ok(got.includes('- 1 in a private repository'), got.join('\n'));
  assert.doesNotMatch(readFileSync(join(root, OUT), 'utf8'), /example\/plans|#7\b|#8\b|#50\b/u);
});

test('a map that names no public repositories lists no blocked ticket and says why', (t) => {
  const { repositories: _, ...unnamed } = map;
  const root = repo(t, snapshot, unnamed);
  const r = status(root);
  assert.equal(r.status, 0, r.stderr);
  const got = blocked(root).join('\n');
  assert.match(got, /Not read: .*repositories/u);
  assert.doesNotMatch(got, /#\d/u);
});

test('without the cache the blocked part says it was not read', (t) => {
  const root = repo(t);
  const r = spawnSync(
    process.execPath,
    [cli, 'status', ...['--snapshot', join(root, 'in/snapshot.json')], ...['--root', root]],
    { encoding: 'utf8' },
  );
  assert.equal(r.status, 0, r.stderr);
  assert.match(blocked(root).join('\n'), /Not read: .*--cache/u);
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
