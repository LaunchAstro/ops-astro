// SPDX-License-Identifier: AGPL-3.0-only
import { expect, it } from 'vitest';

const PARITY = '../../scripts/command-parity.mjs';
const { run } = (await import(
  /* @vite-ignore */
  PARITY
)) as {
  run: (files: Map<string, string>) => { failures: string[] };
};

it.each([
  ['worker constructor', 'new Worker(new URL("./job.mjs", import.meta.url));'],
  ['shared worker constructor', 'new SharedWorker("./job.mjs");'],
  ['global property', 'new globalThis.Worker("./job.mjs");'],
  ['computed global property', 'new self["SharedWorker"]("./job.mjs");'],
  ['constructor alias', 'const Start = Worker; new Start("./job.mjs");'],
  ['destructured constructor', 'const { Worker: Start } = window; new Start("./job.mjs");'],
  ['worker import', 'import Start from "./job.mjs?worker"; new Start();'],
  ['shared worker import', 'import Start from "./job.mjs?sharedworker&inline"; new Start();'],
  ['side effect import', 'import "./job.mjs?worker&url";'],
  ['reordered query', 'import Start from "./job.mjs?x=1&worker";'],
  ['dynamic import', 'void import("./job.mjs?worker");'],
  ['template import', 'void import(`./job.mjs?sharedworker`);'],
  ['re-export', 'export { default } from "./job.mjs?worker";'],
])('refuses an unread worker from a %s', (_name, source) => {
  expect(run(new Map([['planted.ts', source]])).failures).toEqual([
    'planted.ts sends a request itself, with no command or CLI verb',
  ]);
});

it.each([
  ['comment', '// new Worker("./job.mjs?worker");'],
  ['string', 'const example = "new Worker() and ./job.mjs?worker";'],
  ['ordinary module', 'import { work } from "./worker.mjs"; work();'],
  ['raw data import', 'import example from "./worker.mjs?raw"; void example;'],
  ['different query key', 'import value from "./job.mjs?workerName=x";'],
  ['type-only import', 'import type { Worker } from "./job.mjs?worker";'],
])('keeps a %s outside the worker refusal', (_name, source) => {
  expect(run(new Map([['planted.ts', source]])).failures).toEqual([]);
});
