// SPDX-License-Identifier: AGPL-3.0-only
// Shared helpers for scripts/ci/test-summary.mjs (docs/ci/test-summary.md).

import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';

/** A failure or timeout while the peak load was over this is marked load-only. */
export const LOAD_ONLY_OVER = 16;

export const die = (message) => {
  console.error(`test-summary: ${message}`);
  process.exit(2);
};

export const iso = (epoch) =>
  new Date(Math.round(epoch) * 1000).toISOString().replace(/\.\d{3}Z$/u, 'Z');

/** The M5's standing results log: runs.jsonl and actions.jsonl. */
export const resultsDir = () =>
  process.env['TEST_RESULTS_DIR'] || join(homedir(), '.local/state/m5-test-results');

export const readLines = (path) =>
  existsSync(path)
    ? readFileSync(path, 'utf8')
        .split('\n')
        .filter((line) => line.trim() !== '')
    : [];

export const jsonLines = (path) =>
  readLines(path).flatMap((line) => {
    try {
      return [JSON.parse(line)];
    } catch {
      return [];
    }
  });

/** Text bound for a public issue, with URL credentials and absolute paths removed. */
export const redact = (text) =>
  stripVTControlCharacters(String(text))
    .replaceAll(/([a-z][a-z\d+.-]*:\/\/)[^\s/]+@/giu, '$1[redacted]@')
    .replaceAll(
      /(?<![\w./])(?:file:\/\/)?\/(?:Users|home|private|var|tmp)\/[^\s"'<>()[\],]+/gu,
      '[private path]',
    );

const FLAGS = new Set(['security', 'test-bug']);

/** Command-line options: `--unit` repeats; --security and --test-bug take no value. */
export const options = (argv) => {
  const opts = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const key = arg.startsWith('--') ? arg.slice(2) : undefined;
    if (key === undefined) opts._.push(arg);
    else if (FLAGS.has(key)) opts[key] = true;
    else {
      const value = argv[i + 1];
      if (value === undefined) die(`${arg} needs a value`);
      i += 1;
      if (key === 'unit') (opts.unit ??= []).push(value);
      else opts[key] = value;
    }
  }
  return opts;
};
