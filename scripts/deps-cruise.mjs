// SPDX-License-Identifier: AGPL-3.0-only
// Structural dependency rules, and proof that they were read.
//
// Item 9 of the PG0 product ticket asks for dependency-cruiser as a check.
// Running `depcruise` directly is not that check, for a reason this tree
// demonstrates rather than predicts.
//
// dependency-cruiser 18.4.0's default TypeScript path supports
// `typescript: >=2.0.0 <7.0.0`, and says so: "Support for typescript@>=7 will
// follow when its API is published and stable." This repository pins
// typescript 7.0.2. On that path, 18.4.0 points at a TypeScript tree and
// prints `no dependency violations found (0 modules, 0 dependencies cruised)`
// and exits 0. Measured on 18.4.0 on 23 September, not assumed fixed from
// 18.3.0: three TypeScript modules cruised as zero modules, zero errors,
// exit 0. Over a mixed tree it cruises the JavaScript, skips the TypeScript,
// prints nothing at all on stderr and exits 0.
//
// So .dependency-cruiser.cjs sets `parser: 'swc'`. @swc/core parses
// TypeScript without the TypeScript compiler, the whole configured tree is
// read, and a file swc cannot parse stops the cruise: depcruise exits 1 and
// writes no report at all.
//
// An earlier revision of this file instead carried a list of paths declared
// unreadable and skipped. That was a hole, and the coordinator's probe walked
// through it: a syntactically invalid file at a listed path was skipped, and
// the runner printed that the tree was read. Any code placed at that filename
// escaped the gate. There is no exemption list now, and there must not be
// one: a path that cannot be read is a failure, not an entry.
//
// This runner reads the JSON report and fails on five things:
//
//   1. dependency-cruiser returned no readable report, which is what a parse
//      error looks like from here;
//   2. it cruised zero modules, whatever it says about violations;
//   3. a source file in scope was not cruised at all;
//   4. any rule at severity `error` was violated, unless the list below names
//      that very problem;
//   5. the list is missing or empty, names a problem that is gone, names one
//      twice, or holds a line the base branch's copy does not.
//
// The list is tests/ci/deps-cruise-known.txt: the problems this tree had when
// the check began to refuse new ones (#3723), one name a line, compared whole.
// It lets a named problem pass and never a file go unread, and it may only
// shrink. A change that fixes a problem takes its line out. The change that
// takes the last line out takes the file and its reading here out too.
//
// The base is BASE_SHA when set, else origin/$GITHUB_BASE_REF, else
// origin/main, as in scripts/lint-ratchet.mjs, read where this branch left it,
// so a line main has since dropped does not fail a branch that is behind.
//
// The list is this repository's: a tree named by DEPS_CRUISE_ROOT has none,
// and a run on named targets cannot tell that a problem is gone.
//
// Usage: node scripts/deps-cruise.mjs [targets...]
//   DEPS_CRUISE_ROOT    the tree to cruise (default: this repository)
//   DEPS_CRUISE_CONFIG  the configuration (default: <root>/.dependency-cruiser.cjs)

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

const repoRoot = resolve(import.meta.dirname, '..');
const root = resolve(process.env['DEPS_CRUISE_ROOT'] ?? repoRoot);
const config = resolve(process.env['DEPS_CRUISE_CONFIG'] ?? join(root, '.dependency-cruiser.cjs'));

// The tree this repository has. `scripts/` and `tests/` hold the modules that
// import each other; `apps/` and `packages/` are the seven .gitkeep files
// product code will arrive in, and they are named here so the cruise widens
// on its own the day it does.
const DEFAULT_TARGETS = ['scripts', 'tests', 'apps', 'packages'];

const args = process.argv.slice(2);
const targets = args.length > 0 ? args : DEFAULT_TARGETS;

// Every configured target must exist. Filtering the missing ones out would
// let `src typo` pass having cruised only `src`, and the summary would name a
// scope that was never checked.
const missing = targets.filter((t) => !existsSync(join(root, t)));
if (missing.length === targets.length) {
  console.error(`deps-cruise: none of the configured targets exist under ${root}.`);
  process.exit(2);
}
if (missing.length > 0) {
  console.error(`deps-cruise: configured target(s) missing under ${root}: ${missing.join(', ')}.`);
  process.exit(2);
}

const binary = join(repoRoot, 'node_modules/.bin/depcruise');
if (!existsSync(binary)) {
  console.error(`deps-cruise: no dependency-cruiser at ${binary}.`);
  console.error('deps-cruise: run `pnpm install --frozen-lockfile` first.');
  process.exit(2);
}

/** Every source file under a target that the cruise is expected to read. */
const CRUISABLE = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/u;
const sourcesUnder = (dir, found = []) => {
  if (!statSync(dir).isDirectory()) return CRUISABLE.test(dir) ? [relative(root, dir)] : [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) sourcesUnder(full, found);
    else if (CRUISABLE.test(entry.name)) found.push(relative(root, full));
  }
  return found;
};

const run = spawnSync(binary, ['--config', config, '--output-type', 'json', ...targets], {
  cwd: root,
  encoding: 'utf8',
  maxBuffer: 64 * 1024 * 1024,
});

if (run.error !== undefined && run.error !== null) {
  console.error(`deps-cruise: could not run dependency-cruiser: ${String(run.error)}`);
  process.exit(2);
}

let report;
try {
  report = JSON.parse(run.stdout ?? '');
} catch {
  // This is what a parse error looks like from here: swc stops the extraction
  // and depcruise writes no report. It is a gate failure, not a tool problem,
  // so it exits 1 and says nothing about the tree having been read.
  console.error('deps-cruise: dependency-cruiser read no report, so the cruise did not finish.');
  console.error(
    `deps-cruise: a source in ${targets.join(', ')} could not be parsed. Its own\n` +
      `deps-cruise: error follows. depcruise exited ${String(run.status)}.\n`,
  );
  console.error(run.stderr ?? '');
  process.exit(1);
}

const summary = report.summary ?? {};
const cruised = Number(summary.totalCruised ?? 0);
const violations = Array.isArray(summary.violations) ? summary.violations : [];
const modules = Array.isArray(report.modules) ? report.modules : [];
const read = new Set(modules.map((m) => String(m.source ?? '')));

const failures = [];

if (!Array.isArray(summary.violations)) {
  failures.push('the report names no violations at all, not even none, so it was not finished.');
}

// 2. Silence is failure.
if (cruised === 0) {
  failures.push(
    'the cruise read zero modules and still reported no violations.\n' +
      `        Targets: ${targets.join(', ')}\n` +
      '        A tree that cruises nothing is not a clean tree. It is a tree\n' +
      '        that was not read, and dependency-cruiser exits 0 either way.',
  );
}

// 3. A source in scope that was not read. There is no exemption list, by
// design: the hole this closes was exactly such a list.
const skipped = targets.flatMap((t) => sourcesUnder(join(root, t))).filter((f) => !read.has(f));

if (skipped.length > 0) {
  failures.push(
    'sources are in scope and were not cruised:\n' +
      skipped.map((f) => `          ${f}`).join('\n') +
      '\n        A file the cruise did not read is a file the rules did not\n' +
      '        apply to. Make it readable, or take it out of the configured\n' +
      '        targets deliberately. Do not add it to an exemption list.',
  );
}

/**
 * A problem's whole name. dependency-cruiser reports a cycle once, from
 * whichever of its imports sorts first, so two imports do not name it: the
 * whole ring does, written from its first member by name.
 */
function nameOf(v) {
  const rule = String(v.rule?.name ?? 'rule');
  if (Array.isArray(v.cycle) && v.cycle.length > 0) {
    const ring = v.cycle.map((member) => String(member.name));
    const first = ring.indexOf(ring.toSorted()[0]);
    const turned = [...ring.slice(first), ...ring.slice(0, first)];
    return `${rule}: ${[...turned, turned[0]].join(' → ')}`;
  }
  const to = String(v.to ?? '') === String(v.from ?? '') ? '' : ` → ${String(v.to)}`;
  return `${rule}: ${String(v.from)}${to}`;
}

const LIST = 'tests/ci/deps-cruise-known.txt';
const linesOf = (text) => (text === '' ? [] : text.replace(/\n$/u, '').split('\n'));

function git(...gitArgs) {
  const answer = spawnSync('git', gitArgs, { cwd: root, encoding: 'utf8' });
  return answer.status === 0 ? answer.stdout : undefined;
}

const ref = process.env['BASE_SHA'] || `origin/${process.env['GITHUB_BASE_REF'] || 'main'}`;

/** The base branch's commit, or nothing when it cannot be read. */
function baseTip() {
  const tip = git('rev-parse', '--verify', '--quiet', `${ref}^{commit}`)?.trim();
  if (tip || process.env['GITHUB_ACTIONS'] !== 'true' || !ref.startsWith('origin/')) return tip;
  git('fetch', '--no-tags', '--depth=1', 'origin', ref.slice('origin/'.length));
  return git('rev-parse', '--verify', '--quiet', 'FETCH_HEAD^{commit}')?.trim();
}

/** The lines the base branch allows, or undefined for the change that brings the list. */
function baseLines(tip) {
  // Where the branch left the base; a checkout of one commit has only the tip.
  const fork = git('merge-base', 'HEAD', tip)?.trim();
  for (const commit of [fork, tip]) {
    const text = commit && git('show', `${commit}:${LIST}`);
    if (text !== undefined && text !== '') return linesOf(text);
  }
  // No list on the base. Before the base's runner reads one, this change brings
  // it; after, the list is gone for good and no line may return.
  const runner = git('show', `${tip}:scripts/deps-cruise.mjs`);
  return runner !== undefined && !runner.includes(LIST) ? undefined : [];
}

// 5. The list itself, held before anything passes by it.
const listed = root === repoRoot;
const known = new Set();
if (listed) {
  const path = join(root, LIST);
  const lines = existsSync(path) ? linesOf(readFileSync(path, 'utf8')) : undefined;
  if (lines === undefined || lines.length === 0) {
    failures.push(
      `${LIST} is ${lines === undefined ? 'missing' : 'empty'}. If no known problem is left,\n` +
        '        take the file and its reading in scripts/deps-cruise.mjs out together.',
    );
  }
  const tip = baseTip();
  if (!tip) failures.push(`cannot read the base ${ref}; set BASE_SHA to the base branch's commit.`);
  const base = tip ? baseLines(tip) : undefined;
  for (const line of lines ?? []) {
    if (known.has(line)) failures.push(`twice in the list: ${line}`);
    else if (base !== undefined && !base.includes(line)) {
      failures.push(`not on the base's list: ${line}\n        ${LIST} may only shrink.`);
    }
    known.add(line);
  }
}

// 4. The rules themselves. The severity sits on the rule the violation cites,
// not on the violation, and reading the wrong one silently drops every
// finding. It did, until the cycle fixture in tests/ci/deps-cruise-cases.mjs
// caught it.
const found = new Set();
for (const v of violations) {
  const severity = String(v.rule?.severity ?? v.severity ?? '');
  if (severity !== 'error') continue;
  const name = nameOf(v);
  found.add(name);
  if (!known.has(name)) failures.push(listed ? `new problem: ${name}` : name);
}

if (listed && args.length === 0) {
  for (const line of known) {
    if (!found.has(line))
      failures.push(`no longer there: ${line}\n        Take it out of ${LIST}.`);
  }
}

console.log(
  `deps-cruise: ${String(cruised)} module(s) cruised across ${String(targets.length)} target(s): ${targets.join(', ')}`,
);

if (failures.length > 0) {
  console.error(`\ndeps-cruise: ${String(failures.length)} problem(s)\n`);
  for (const f of failures) console.error(`  ${f}\n`);
  process.exit(1);
}

if (listed) {
  const passed = [...found].filter((name) => known.has(name)).length;
  console.log(`deps-cruise: ${String(passed)} known problem(s) passed by name, from ${LIST}.`);
}
console.log('deps-cruise: the structural rules hold, and the tree was actually read.');
