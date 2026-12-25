// SPDX-License-Identifier: AGPL-3.0-only
//
// The client questionnaire's practice run (#3891): one command that walks a made-up client from
// invitation to submit in a real browser, on a private copy of the app that it builds and removes.
//
//   node tests/journey/questionnaire-practice-run.ts [--evidence DIR] [--headed]
//
// It refuses to start beside any setting that names production, another machine or real mail
// (`questionnaire-practice-refusals.ts`), and without the pinned images, which it never pulls.
// Everything it starts listens on 127.0.0.1. It leaves a page of steps with pictures in
// `.local/practice-run/<time>/index.html`, and exits 0 when every step passed, 1 when one did
// not, 2 when it refused to start.

import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Page } from 'playwright';
import { localEnvironment } from '../../apps/api/server.ts';
import { launchChromium } from '../support/chromium.ts';
import { run as runCommand } from '../../scripts/local/journey-stack.ts';
import { wrongPlace } from './questionnaire-practice-refusals.ts';
import { sparePort, Started } from './questionnaire-practice-sign-in.ts';
import { passed, plain, writeReport, type Step } from './questionnaire-practice-report.ts';

const ROOT = resolve(import.meta.dirname, '../..');

/** Steps main cannot pass yet, each with the change it waits for. Take one out as it lands. */
const WAITS: readonly Step[] = [
  {
    name: "The team reads the website answers on the client's card",
    detail:
      "Waits for #3911. The client's card shows the brand voice answers only; the team reads the website answers on the form's own page.",
    status: 'waits',
    pictures: [],
  },
  {
    name: 'A website answer the server refused is saved by Try again',
    detail: 'Waits for #3778. A lost website answer, which is not a refused one, is tried above.',
    status: 'waits',
    pictures: [],
  },
  {
    name: 'The AI permission switch recovers after a lost connection',
    detail: 'Waits for #2986.',
    status: 'waits',
    pictures: [],
  },
];

const args = process.argv.slice(2).filter((arg) => arg !== '--');
const stamp = new Date().toISOString().replaceAll(/[:.]/gu, '-');
const named = args.indexOf('--evidence');
const evidence = resolve(
  named === -1 ? join(ROOT, '.local', 'practice-run', stamp) : (args[named + 1] ?? ''),
);

function say(line: string): void {
  console.log(`practice run: ${plain(line)}`);
}

/** The run's steps: each one's outcome kept, and nothing tried after the first that failed. */
function stepsInto(steps: Step[]) {
  let pictures: string[] = [];
  let broken = false;
  const picture = async (page: Page): Promise<void> => {
    const place = String(steps.length + 1).padStart(2, '0');
    const file = `step-${place}-${String(pictures.length + 1)}.png`;
    await page.screenshot({ path: join(evidence, file) });
    pictures.push(file);
  };
  const keep = (name: string, status: Step['status'], detail: string): void => {
    steps.push({ name, status, detail, pictures });
    pictures = [];
    say(`${status.padEnd(11)} ${name}${detail === '' ? '' : `: ${detail}`}`);
  };
  const step = async (name: string, page: Page, walk: () => Promise<string>): Promise<void> => {
    if (broken) {
      keep(name, 'not reached', 'an earlier step failed');
      return;
    }
    let status: Step['status'] = 'pass';
    let detail: string;
    try {
      detail = await walk();
    } catch (error) {
      broken = true;
      status = 'fail';
      detail = String(error);
    }
    try {
      await picture(page);
    } catch (error) {
      detail += ` (no picture: ${String(error)})`;
    }
    keep(name, status, detail);
  };
  return { step, picture, keep };
}

/** One stop, whoever asks first: a person's Ctrl-C half way, or the end of the run. */
function stopOnce(started: Started): () => Promise<readonly string[]> {
  let stopping: Promise<readonly string[]> | undefined;
  const stop = async (): Promise<readonly string[]> => await (stopping ??= started.stop());
  for (const [signal, code] of [
    ['SIGINT', 130],
    ['SIGTERM', 143],
  ] as const) {
    process.once(signal, () => {
      say('stopping: removing what this run made');
      void stop().then((left) => {
        for (const part of left) say(`not removed: ${part}`);
        process.exit(code);
      });
    });
  }
  return stop;
}

/** The steps main cannot pass yet, the page, and the verdict. */
function finish(steps: Step[], head: string): number {
  steps.push(...WAITS);
  for (const each of WAITS) say(`${'waits'.padEnd(11)} ${each.name}`);
  const page = writeReport(evidence, steps, head);
  say(`${passed(steps) ? 'PASS' : 'FAIL'}: ${page}`);
  return passed(steps) ? 0 : 1;
}

async function main(): Promise<number> {
  const wrong = wrongPlace(localEnvironment());
  for (const refusal of wrong) say(`refused: ${refusal}`);
  if (wrong.length > 0) return 2;

  // Loaded only now: nothing of the copy is read before the settings have been judged.
  const { refusalsFor, startPrivateCopy } = await import('./questionnaire-practice-stack.ts');
  const { walkQuestionnaire } = await import('./questionnaire-practice-walk.ts');
  const name = `questionnaire-practice-${randomUUID().slice(0, 8)}`;
  const ports = {
    pg: await sparePort(),
    auth: await sparePort(),
    api: await sparePort(),
    web: await sparePort(),
  };
  const refusals = await refusalsFor(ports, name);
  for (const refusal of refusals) say(`refused: ${refusal}`);
  if (refusals.length > 0) return 2;

  mkdirSync(evidence, { recursive: true });
  const steps: Step[] = [];
  const { step, picture, keep } = stepsInto(steps);
  const started = new Started();
  const stop = stopOnce(started);

  const head = runCommand('git', ['rev-parse', '--short=12', 'HEAD']).out.trim();
  try {
    say('building the private copy (a few minutes the first time)');
    const copy = await startPrivateCopy({ name, ports, evidence, started });
    keep('A private copy is built on this machine', 'pass', `everything on 127.0.0.1, ${name}`);
    const browser = await launchChromium({ headless: !args.includes('--headed') });
    started.add('browser', async () => await browser.close());
    await walkQuestionnaire(browser, copy, { step, picture });
  } catch (error) {
    keep('The run itself', 'fail', String(error));
  }
  const left = await stop();
  keep(
    'What the run made is removed',
    left.length === 0 ? 'pass' : 'fail',
    left.length === 0 ? 'containers, network, database, keys and processes' : left.join('; '),
  );
  return finish(steps, head);
}

process.exitCode = await main();
