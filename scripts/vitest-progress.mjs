// SPDX-License-Identifier: AGPL-3.0-only
// A vitest reporter that appends one JSON line per file and test, as it
// happens, to the file TEST_PROGRESS_FILE names (docs/ci/test-summary.md). A
// run that a time limit kills still shows the test it was in; vitest's own
// reports are written only at the end. Without TEST_PROGRESS_FILE it writes
// nothing. SUITE_PART, when set, is recorded with each file.

import { appendFileSync } from 'node:fs';
import { relative } from 'node:path';

const firstLine = (text) =>
  String(text ?? '')
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line !== '') ?? null;

export default class Progress {
  constructor() {
    this.root = process.cwd();
  }

  onInit(ctx) {
    if (ctx?.config?.root) this.root = ctx.config.root;
  }

  emit(event) {
    const path = process.env['TEST_PROGRESS_FILE'];
    if (!path) return;
    appendFileSync(path, `${JSON.stringify({ t: Date.now() / 1000, ...event })}\n`);
  }

  file(testModule) {
    return relative(this.root, testModule.moduleId).split('\\').join('/');
  }

  onTestModuleStart(testModule) {
    this.emit({
      event: 'file-start',
      file: this.file(testModule),
      part: process.env['SUITE_PART'] || null,
    });
  }

  onTestCaseReady(testCase) {
    this.emit({ event: 'test-start', file: this.file(testCase.module), test: testCase.fullName });
  }

  onTestCaseResult(testCase) {
    const result = testCase.result();
    if (result.state === 'skipped' || result.state === 'pending') return;
    const failed = result.state === 'failed';
    const error = failed ? result.errors?.[0] : undefined;
    this.emit({
      event: 'test-end',
      file: this.file(testCase.module),
      test: testCase.fullName,
      result: failed ? 'fail' : 'pass',
      assertion: error
        ? firstLine(
            `${error.name && !String(error.message).startsWith(error.name) ? `${error.name}: ` : ''}${error.message}`,
          )
        : null,
    });
  }

  onTestModuleEnd(testModule) {
    const state = testModule.state();
    this.emit({
      event: 'file-end',
      file: this.file(testModule),
      result: state === 'failed' ? 'fail' : 'pass',
    });
  }
}
