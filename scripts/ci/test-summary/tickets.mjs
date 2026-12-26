// SPDX-License-Identifier: AGPL-3.0-only
// Failures reach people: the automatic report on a run's reds, and the bug
// ticket the agent acting on the results log writes for a real failure
// (NATHAN-TEST-RESULTS points 9 and 11-15, docs/ci/test-summary.md).

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { LOAD_ONLY_OVER, die, redact } from './common.mjs';
import { appendAction } from './results-log.mjs';
import { entryId, writeSummary } from './summary.mjs';

const gh = (args, input) => spawnSync('gh', args, { encoding: 'utf8', input });

// A log path as `~/...`, so a public ticket names it without the home folder.
const homePath = (path) => (path ? String(path).replace(homedir(), '~') : '(unknown)');
const logOf = (s, unitName) => homePath(s.units.find((u) => u.unit === unitName)?.log);
const describeFailure = (f, u, key) =>
  f
    ? `${f.result} ${f.file}${f.part ? ` [${f.part}]` : ''}`
    : `unit ${key} ${u.result}, exit ${u.exit}${u.step ? `, step "${u.step}"` : ''}`;
const headOf = (s) => [
  'Opened from an M5 test run, for an agent to pick up (docs/ci/test-summary.md). ' +
    `Results-log entry: ${entryId(s)}.`,
  '',
];

/** The automatic report: what went red and the entry to read; the rest waits for `ticket`. */
const reportBody = (s, key, { result }) =>
  [...headOf(s), `- What failed: ${key}`, `- Result: ${result === 'timeout' ? 'timeout' : 'red'}`]
    .map((line) => redact(line))
    .join('\n');

/** A security finding: section, type and test name only; the detail stays in the private log. */
const securityBody = (s, key, f, u, facts) =>
  [
    ...headOf(s),
    '- Type: bug',
    `- Section: ${facts.section}`,
    `- Failing test: ${f?.test ?? describeFailure(f, u, key)}`,
    '- Detail: in the private log on the M5, under the results-log entry above.',
  ].join('\n');

const causeOf = (facts) => facts.cause || `cause not yet found. Checked: ${facts.causeNotFound}`;

/** The ticket body, with the facts the acting agent gives. */
const ticketBody = (s, key, f, u, facts) => {
  if (facts.security) return securityBody(s, key, f, u, facts);
  return [
    ...headOf(s),
    `- Type: bug${facts.testBug ? ' (test bug: the test itself is at fault)' : ''}`,
    `- Severity: ${facts.severity} (${facts.reason})`,
    `- Section: ${facts.section}`,
    `- What failed: ${describeFailure(f, u, key)}`,
    `- Failing check: ${facts.check}`,
    `- Code under test: ${facts.code}`,
    `- Cause: ${causeOf(facts)}`,
    `- Failing test: ${f?.test ?? '(none named)'}`,
    `- First assertion: ${f?.assertion ?? '(none)'}`,
    `- Load-only (load over ${LOAD_ONLY_OVER}): ${f?.loadOnly ? 'yes' : 'no'}`,
    `- Commit: ${s.commit ?? 'unknown'}`,
    `- Run: ${s.runner} ${s.run}, ${s.start} to ${s.end}`,
    `- Full log: ${logOf(s, f?.unit ?? key)} (on the M5)`,
  ]
    .map((line) => redact(line))
    .join('\n');
};

const openIssues = (repo, label) => {
  const listed = gh(
    ['issue', 'list', '-R', repo, '--label', label, '--state', 'open'].concat([
      '--limit',
      '500',
      '--json',
      'number,title',
    ]),
  );
  try {
    return { open: listed.status === 0 ? JSON.parse(listed.stdout) : null, error: listed.stderr };
  } catch {
    return { open: null, error: 'gh printed no JSON' };
  }
};
const failed = (key, issue, error) => ({ key, result: 'failed', issue, error: redact(error) });

/** Comment on the open ticket with this title, or open one. Returns a reports entry. */
const fileTicket = (repo, key, labels, body) => {
  const title = `test red: ${key}`;
  const describe = 'A test run on the M5 went red; for agents';
  gh(
    ['label', 'create', labels[0], '-R', repo, '--force', '--color', 'B60205'].concat([
      '--description',
      describe,
    ]),
  );
  const { open, error } = openIssues(repo, labels[0]);
  if (open === null) return failed(key, null, `listing open issues failed: ${error.trim()}`);
  const hit = open.find((issue) => issue.title === title);
  const done = hit
    ? gh(['issue', 'comment', String(hit.number), '-R', repo, '--body-file', '-'], body)
    : gh(
        ['issue', 'create', '-R', repo, '--title', title, '--label', labels.join(',')].concat([
          '--body-file',
          '-',
        ]),
        body,
      );
  if (done.status !== 0)
    return failed(key, hit?.number ?? null, done.stderr.trim() || `gh exited ${done.status}`);
  if (hit && labels.length > 1)
    gh(['issue', 'edit', String(hit.number), '-R', repo, '--add-label', labels.join(',')]);
  const number = hit?.number ?? Number(done.stdout.match(/\/issues\/(\d+)/u)?.[1] ?? Number.NaN);
  const issue = Number.isFinite(number) ? number : null;
  return { key, result: hit ? 'commented' : 'opened', issue, error: null };
};

/** Each red file, and each red unit with no file named in it. */
const targetsOf = (s) => [
  ...s.files.filter((f) => f.result !== 'pass').map((f) => ({ key: f.file, f, u: undefined })),
  ...s.units
    .filter(
      (u) => u.result !== 'pass' && !s.files.some((f) => f.unit === u.unit && f.result !== 'pass'),
    )
    .map((u) => ({ key: u.unit, f: undefined, u })),
];

const readSummary = (path) => {
  if (!path || !existsSync(path)) die('needs a summary.json');
  return JSON.parse(readFileSync(path, 'utf8'));
};

/** `report`: every red reaches a ticket; a load-only red waits for its one solo rerun. */
export const report = (opts) => {
  const path = opts._[0];
  const s = readSummary(path);
  if (!opts.repo) die('report needs --repo');
  const labels = [opts.label ?? 'test-red', 'type: bug'];
  const seen = new Set();
  s.reports = [];
  for (const { key, f, u } of targetsOf(s)) {
    if (seen.has(key)) continue;
    seen.add(key);
    s.reports.push(
      f?.loadOnly
        ? { key, result: 'rerun-first', issue: null, error: null }
        : fileTicket(opts.repo, key, labels, reportBody(s, key, f ?? u)),
    );
  }
  writeSummary(path, s);
  const bad = s.reports.filter((r) => r.result === 'failed');
  for (const r of bad) console.error(`test-summary: report failed for ${r.key}: ${r.error}`);
  process.exit(bad.length > 0 ? 1 : 0);
};

const checkTicketOptions = (opts) => {
  for (const k of ['repo', 'by', 'section']) if (!opts[k]) die(`ticket needs --${k}`);
  if (opts.security) return;
  if (!['major', 'minor'].includes(opts.severity))
    die('ticket needs --severity major|minor (major: breaks a user path, security, data or money)');
  if (!opts.reason) die('ticket needs --reason for its severity');
  if (!opts.check || !opts.code) die('ticket needs --check and --code as <file>:<line>');
  if (!opts.cause && !opts['cause-not-found'])
    die('ticket needs --cause, or --cause-not-found <what was checked>');
};

/** `ticket`: the acting agent's bug ticket for one real failure, logged against its entry. */
export const ticket = (opts) => {
  const [path, key] = opts._;
  const s = readSummary(path);
  if (!key) die('ticket needs <summary.json> <file or unit>');
  checkTicketOptions(opts);
  const target = targetsOf(s).find((t) => t.key === key);
  if (!target) die(`${key} did not fail in this run`);
  const security = opts.security === true;
  const facts = {
    security,
    section: opts.section,
    severity: opts.severity,
    reason: opts.reason,
    check: opts.check,
    code: opts.code,
    cause: opts.cause,
    causeNotFound: opts['cause-not-found'],
    testBug: opts['test-bug'] === true,
  };
  const labels = ['test-red', 'type: bug', `area: ${opts.section}`];
  if (!security) labels.push(`severity:${opts.severity}`);
  if (facts.testBug && !security) labels.push('test-bug');
  const result = fileTicket(opts.repo, key, labels, ticketBody(s, key, target.f, target.u, facts));
  if (result.result === 'failed') {
    console.error(`test-summary: ticket failed for ${key}: ${result.error}`);
    process.exit(1);
  }
  appendAction(entryId(s), 'ticket', opts.by, `#${result.issue}`);
  console.log(`test-summary: ${result.result} #${result.issue} for ${key}`);
};
