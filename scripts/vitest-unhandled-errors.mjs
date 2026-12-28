// SPDX-License-Identifier: AGPL-3.0-only
// A vitest reporter for scripts/db-conformance.mjs: how many errors vitest
// raised outside any test, written to the file UNHANDLED_ERRORS_FILE names.
// vitest's JSON report leaves unhandled rejections and errors out (S1862-1),
// so beside a failed test they would look like a failure only its tests own,
// and the timing-failure rule would re-run it.
//
// It also writes each describe block's own errors (a failed `beforeAll` or
// `afterAll`) to the file SUITE_ERRORS_FILE names, as a JSON list of
// { suite, error } with the error's first line. The JSON report keeps only a
// file's errors, so a describe-level hook that failed left every case
// `skipped` with no reason (staging-hosted-roles, 22 Dec 2026).

import { writeFileSync } from 'node:fs';

const firstLine = (error) => {
  const name = String(error?.name ?? 'Error');
  const message = String(error?.message ?? error ?? '');
  const head = message.split('\n').find((line) => line.trim() !== '') ?? '';
  return `${name}: ${head.trim()}`;
};

export default class UnhandledErrors {
  onTestRunEnd(modules, unhandledErrors) {
    const file = process.env['UNHANDLED_ERRORS_FILE'];
    if (file) writeFileSync(file, String(unhandledErrors.length));
    const suites = process.env['SUITE_ERRORS_FILE'];
    if (!suites) return;
    const found = [];
    for (const module of modules ?? []) {
      for (const suite of module.children.allSuites()) {
        for (const error of suite.errors())
          found.push({ suite: suite.fullName, error: firstLine(error) });
      }
    }
    writeFileSync(suites, JSON.stringify(found));
  }
}
