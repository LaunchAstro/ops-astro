// SPDX-License-Identifier: AGPL-3.0-only
// The self-map proof's answer key (docs/map/questions.json), checked against
// the code: section answers against the map, dependency answers against the
// generated connections, status answers against the status file, command
// answers against the package scripts and MAP.md.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { compile, readMap } from '../../scripts/repo-map/map.mjs';

const root = join(import.meta.dirname, '..', '..');
const read = (path) => readFileSync(join(root, path), 'utf8');
const owner = compile(readMap(join(root, 'docs/map/sections.json')));
const connections = read('docs/map/connections.md').split('\n');
const status = read('docs/map/status.md').split('\n');
const scripts = JSON.parse(read('package.json')).scripts;
const map = read('MAP.md');
const row = (id) =>
  status
    .find((l) => l.startsWith(`| ${id} |`))
    ?.split('|')
    .map((c) => c.trim());

const CHECKS = {
  which: (c) => assert.equal(owner(c.which) ?? 'unowned', c.is),
  connections: (c) => {
    assert.ok(connections.includes(c.connections), `connections lacks: ${c.connections}`);
    if (c.also) assert.ok(connections.includes(c.also), `connections lacks: ${c.also}`);
  },
  notStarted: (c) => {
    for (const id of c.notStarted) assert.equal(row(id)?.[3], 'not started', id);
  },
  bugs: (c) => assert.equal(row(c.bugs)?.[5], c.are),
  script: (c) => {
    assert.ok(scripts[c.script], `no script ${c.script}`);
    if (c.runs) assert.ok(scripts[c.script].includes(c.runs));
    if (c.mapSays) assert.ok(map.includes(c.mapSays));
  },
  mapSays: (c) => assert.ok(map.includes(c.mapSays), `MAP.md lacks: ${c.mapSays}`),
  contains: (c) => {
    for (const [file, text] of c.contains) assert.ok(read(file).includes(text), `${file}: ${text}`);
  },
};

const { questions } = JSON.parse(read('docs/map/questions.json'));

test('the question set has twelve questions, each with an answer and a check', () => {
  assert.equal(questions.length, 12);
  for (const q of questions) {
    assert.ok(q.q && q.answer, `question ${q.id}`);
    assert.ok(
      Object.keys(q.check).some((k) => k in CHECKS),
      `question ${q.id} has no check`,
    );
  }
});

for (const q of questions)
  test(`answer ${q.id} holds against the code`, () => {
    const kind = Object.keys(q.check).find((k) => k in CHECKS);
    CHECKS[kind](q.check);
  });
