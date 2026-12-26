// SPDX-License-Identifier: AGPL-3.0-only
// The run's summary.json and summary.md, and its line in the results log.

import { appendFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { LOAD_ONLY_OVER, die, iso, resultsDir } from './common.mjs';
import {
  filesFromLog,
  filesFromProgress,
  loadSamples,
  peakLoad,
  stepOf,
  unitResult,
} from './read.mjs';

const fileLine = (f) =>
  `- ${f.result} ${f.file}${f.part ? ` [${f.part}]` : ''}${f.unit ? ` (${f.unit})` : ''}` +
  `${f.loadOnly ? ' load-only' : ''}: ${f.test}${f.assertion ? ` -- ${f.assertion}` : ''}`;
const unitLine = (u) =>
  `- ${u.result} ${u.unit} exit ${u.exit} after ${u.seconds}s` +
  `${u.step ? `, in step "${u.step}"` : ''}: ${u.log}`;
const reportLine = (r) =>
  r.result === 'failed'
    ? `- report failed for ${r.key}: ${r.error}`
    : `- ${r.result} ${r.issue === null ? '' : `#${r.issue} `}for ${r.key}`;

/** The short Markdown view beside summary.json. */
const markdown = (s) => {
  const bad = s.files.filter((f) => f.result !== 'pass');
  const count = (r) => bad.filter((f) => f.result === r).length;
  const out = [
    `# ${s.runner} ${s.run}: ${s.outcome}`,
    '',
    `Commit ${s.commit ?? 'unknown'}, ${s.start} to ${s.end} (${s.seconds}s), ` +
      `load ${s.loadStart ?? '?'} at start, ${s.loadPeak ?? '?'} at peak.`,
  ];
  if (s.reason) out.push('', `Reason: ${s.reason}`);
  out.push(
    '',
    `Files: ${s.files.length - bad.length} passed, ${count('fail')} failed, ${count('timeout')} timed out.`,
    ...bad.map((f) => fileLine(f)),
  );
  const badUnits = s.units.filter((u) => u.result !== 'pass');
  if (badUnits.length > 0) out.push('', 'Units not green:', ...badUnits.map((u) => unitLine(u)));
  if (s.reports.length > 0) out.push('', 'Reports:', ...s.reports.map((r) => reportLine(r)));
  return `${out.join('\n')}\n`;
};

const outcomeOf = (s) => {
  if (s.outcome === 'deferred' || s.outcome === 'setup-failed') return s.outcome;
  const green =
    s.units.every((u) => u.result === 'pass') &&
    s.files.every((f) => f.result === 'pass') &&
    s.reports.every((r) => r.result !== 'failed');
  return green ? 'pass' : 'red';
};

/** Write summary.json and summary.md, the outcome worked out afresh. */
export const writeSummary = (path, summary) => {
  summary.outcome = outcomeOf(summary);
  writeFileSync(path, `${JSON.stringify(summary, null, 2)}\n`);
  writeFileSync(join(dirname(path), 'summary.md'), markdown(summary));
};

export const entryId = (s) => `${s.runner}/${s.run}/${s.start}`;

/** The run's line in the results log. */
const entryOf = (summary, path) => {
  const count = (r) => summary.files.filter((f) => f.result === r).length;
  // A unit that went wrong with no file named in it gave no usable result.
  const unnamed = summary.units.filter(
    (u) =>
      u.result !== 'pass' && !summary.files.some((f) => f.unit === u.unit && f.result !== 'pass'),
  ).length;
  return {
    schema: 'test-results-log/1',
    id: entryId(summary),
    runner: summary.runner,
    project: summary.project,
    run: summary.run,
    commit: summary.commit,
    start: summary.start,
    end: summary.end,
    outcome: summary.outcome,
    fail: count('fail'),
    timeout: count('timeout'),
    loadOnly: summary.files.filter((f) => f.loadOnly).length,
    unnamed,
    summary: path,
  };
};

/** One `--unit <name>:<exit>:<seconds>:<log>[:<progress>]`: its files and its own line. */
const readUnit = (spec, end, samples) => {
  const [unit, exitText, secondsText, log, progress] = spec.split(':');
  if (!unit || log === undefined)
    die(`--unit ${spec} is not <name>:<exit>:<seconds>:<log>[:<progress>]`);
  const exit = Number(exitText);
  const found =
    progress && existsSync(progress)
      ? filesFromProgress(progress, unit, end)
      : filesFromLog(log, unit);
  const files = found.map((f) => {
    const timed = f.start !== undefined;
    const peak = timed ? peakLoad(samples, f.start, f.end) : null;
    const failed = f.result !== 'pass';
    return {
      file: f.file,
      part: f.part,
      unit,
      result: f.result,
      seconds: f.seconds ?? (timed ? Math.round((f.end - f.start) * 10) / 10 : null),
      test: failed ? f.test : null,
      assertion: failed ? f.assertion : null,
      loadOnly: failed && peak !== null && peak > LOAD_ONLY_OVER,
    };
  });
  const own = {
    unit,
    result: unitResult(exit),
    exit,
    seconds: Number(secondsText),
    step: stepOf(log, exit),
    log,
  };
  return { files, own };
};

const appendResults = (entry, path) => {
  mkdirSync(resultsDir(), { recursive: true });
  appendFileSync(join(resultsDir(), 'runs.jsonl'), `${JSON.stringify(entry)}\n`);
  const events = process.env['TEST_RESULTS_EVENTS'];
  if (!events) return;
  appendFileSync(
    events,
    `${iso(Date.now() / 1000)} TEST-RUN ${entry.runner} ${entry.run} outcome=${entry.outcome} ` +
      `fail=${entry.fail} timeout=${entry.timeout} loadOnly=${entry.loadOnly} id=${entry.id} summary=${path}\n`,
  );
};

/** `build`: the summary, and its line in the results log (and the round's events.log). */
export const build = (opts) => {
  for (const key of ['out', 'runner', 'run', 'start', 'end'])
    if (opts[key] === undefined) die(`build needs --${key}`);
  const start = Number(opts.start);
  const end = Number(opts.end);
  if (!Number.isFinite(start) || !Number.isFinite(end)) die('--start and --end are epoch seconds');
  const samples = loadSamples(opts.load);
  const read = (opts.unit ?? []).map((spec) => readUnit(spec, end, samples));
  const summary = {
    schema: 'test-summary/1',
    runner: opts.runner,
    project: opts.project ?? 'LaunchAstro/ops-astro',
    run: opts.run,
    commit: opts.commit ?? null,
    start: iso(start),
    end: iso(end),
    seconds: Math.round(end - start),
    loadStart: peakLoad(samples, start, start),
    loadPeak: peakLoad(samples, start, end),
    outcome: opts.outcome ?? null,
    reason: opts.reason ?? null,
    files: read.flatMap((r) => r.files),
    units: read.map((r) => r.own),
    reports: [],
  };
  mkdirSync(opts.out, { recursive: true });
  const path = resolve(opts.out, 'summary.json');
  writeSummary(path, summary);
  const entry = entryOf(summary, path);
  appendResults(entry, path);
  console.log(`test-summary: ${entry.outcome} ${path}`);
};
