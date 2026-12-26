// SPDX-License-Identifier: AGPL-3.0-only
// What a run left behind, read for its summary: the progress reporter's
// events (scripts/vitest-progress.mjs), or db-conformance's own log lines
// when a run had no progress file, and the machine's load samples.

import { existsSync, readFileSync } from 'node:fs';
import { stripVTControlCharacters } from 'node:util';
import { jsonLines, readLines } from './common.mjs';

/** Load samples: `<epoch> <load>` lines, sorted by time. */
export const loadSamples = (path) =>
  path === undefined
    ? []
    : readLines(path)
        .map((line) => line.trim().split(/\s+/u).map(Number))
        .filter(([t, l]) => Number.isFinite(t) && Number.isFinite(l))
        .map(([t, l]) => ({ t, l }))
        .toSorted((a, b) => a.t - b.t);

/** The highest load from the last sample at or before `from`, up to `to`. */
export const peakLoad = (samples, from, to) => {
  let peak = null;
  for (const { t, l } of samples) {
    if (t <= from) peak = l;
    else if (t <= to) peak = Math.max(peak ?? l, l);
  }
  return peak;
};

const keyOf = (e) => `${e.file}#${e.part ?? ''}`;
const splitItem = (item) => {
  const [file, part] = item.split('#');
  return { file, part: part ?? null };
};
const logLines = (log) =>
  existsSync(log) ? stripVTControlCharacters(readFileSync(log, 'utf8')).split('\n') : [];

const applyEvent = (f, e) => {
  if (e.event === 'test-start') f.running = e.test;
  else if (e.event === 'test-end') {
    if (f.running === e.test) f.running = null;
    if (e.result === 'fail' && f.test === null) {
      f.test = e.test;
      f.assertion = e.assertion ?? null;
    }
  } else if (e.event === 'file-end') {
    f.end = e.t;
    f.result = e.result === 'pass' ? 'pass' : 'fail';
  }
};

/**
 * Files from the progress reporter's events, in the order they started. A
 * file that started and never ended is a timeout, named by the test it was in.
 */
export const filesFromProgress = (path, unit, end) => {
  const files = new Map();
  for (const e of jsonLines(path)) {
    if (e.event === 'file-start') {
      files.set(keyOf(e), {
        file: e.file,
        part: e.part ?? null,
        unit,
        start: e.t,
        end: null,
        result: null,
        test: null,
        assertion: null,
        running: null,
      });
      continue;
    }
    const f =
      files.get(keyOf(e)) ?? [...files.values()].toReversed().find((x) => x.file === e.file);
    if (f !== undefined) applyEvent(f, e);
  }
  for (const f of files.values()) {
    if (f.end === null) {
      Object.assign(f, {
        result: 'timeout',
        end,
        test: f.running ?? '(before the first test)',
        assertion: null,
      });
    } else if (f.result === 'fail' && f.test === null) {
      f.test = '(no failing test: an error outside any test)';
    }
  }
  return [...files.values()];
};

/** db-conformance's lines: first failed assertion, time and verdict per item. */
const scanLog = (lines) => {
  const firstFailure = new Map();
  const seconds = new Map();
  const verdicts = new Map();
  for (let i = 0; i < lines.length; i += 1) {
    let m = lines[i].match(/^db-conformance: failed assertion in (\S+)(?: \[(\d+\/\d+)\])?$/u);
    if (m) {
      const item = m[2] ? `${m[1]}#${m[2]}` : m[1];
      if (!firstFailure.has(item)) {
        firstFailure.set(item, {
          test: (lines[i + 1] ?? '').trim() || null,
          assertion: (lines[i + 2] ?? '').trim() || null,
        });
      }
      continue;
    }
    m = lines[i].match(/^db-conformance: (\S+) moved the database counter by \d+ in ([\d.]+)s\.$/u);
    if (m) seconds.set(m[1], Number(m[2]));
    m = lines[i].match(/^db-conformance: verdict (ok|failed) (\S+?):/u);
    if (m) verdicts.set(m[2], m[1] === 'ok' ? 'pass' : 'fail');
  }
  return { firstFailure, seconds, verdicts };
};

/** Files from a log with no progress file, in the order the log timed them. */
export const filesFromLog = (log, unit) => {
  const { firstFailure, seconds, verdicts } = scanLog(logLines(log));
  // A failed assertion with no verdict: the limit ended the run first.
  for (const item of firstFailure.keys()) if (!verdicts.has(item)) verdicts.set(item, 'fail');
  const order = [...new Set([...seconds.keys(), ...verdicts.keys()])];
  return order
    .filter((item) => verdicts.has(item))
    .map((item) => {
      const result = verdicts.get(item);
      const failure = firstFailure.get(item) ?? { test: '(not named in the log)', assertion: null };
      const { file, part } = splitItem(item);
      return {
        file,
        part,
        unit,
        seconds: seconds.get(item) ?? null,
        result,
        test: result === 'fail' ? failure.test : null,
        assertion: result === 'fail' ? failure.assertion : null,
      };
    });
};

/** The unit's step that failed, or was running when the limit ended it. */
export const stepOf = (log, exit) => {
  if (exit === 0) return null;
  let running = null;
  let failed = null;
  for (const line of logLines(log)) {
    let m = line.match(/^--- step: (.+)$/u);
    if (m) running = m[1];
    m = line.match(/^STEP (PASS|FAIL) \S+(?: \([^)]*\))? \d+s (.+)$/u);
    if (m) {
      if (m[1] === 'FAIL' && failed === null) failed = m[2];
      running = null;
    }
  }
  return running ?? failed;
};

export const unitResult = (exit) => {
  if (exit === 0) return 'pass';
  return [124, 137, 143].includes(exit) ? 'timeout' : 'fail';
};
