// SPDX-License-Identifier: AGPL-3.0-only
//
// The client pages' walk (#4202): one command that has two made-up people work on the same client
// at once in real browsers, on a private copy of the app that it builds and removes.
//
//   node tests/journey/crm-walk-run.ts [--evidence DIR] [--headed]
//
// The copy, the refusal to start beside any setting that names production, another machine or
// real mail, and the page of steps are the questionnaire practice run's
// (`questionnaire-practice-run.ts`). It leaves its page in `.local/crm-walk/<time>/` and exits 0
// when every step passed, 1 when one did not, 2 when it refused to start.

import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Page } from 'playwright';
import { localEnvironment } from '../../apps/api/server.ts';
import { run as runCommand } from '../../scripts/local/journey-stack.ts';
import { launchChromium } from '../support/chromium.ts';
import type { Walk } from './questionnaire-practice-form.ts';
import { evidenceFolder, wrongPlace } from './questionnaire-practice-refusals.ts';
import { passed, plain, writeReport, type Step } from './questionnaire-practice-report.ts';
import { sparePort, Started } from './questionnaire-practice-sign-in.ts';
import type { Ports } from './questionnaire-practice-stack.ts';

const ROOT = resolve(import.meta.dirname, '../..');
const ABOUT = {
  title: 'Client pages walk',
  madeWith: 'Made-up people, mock mail, private copy on this machine.',
};

/** Steps that wait for another change, each with the change. Write one as its change lands. */
const WAITS: readonly (readonly [string, string])[] = [
  [
    "A new lead's typed name stands through a failed read",
    'Waits for #4196. The form lies under the read of the board.',
  ],
];

const args = process.argv.slice(2).filter((arg) => arg !== '--');
const stamp = new Date().toISOString().replaceAll(/[:.]/gu, '-');
const asked = evidenceFolder(args, join(ROOT, '.local', 'crm-walk', stamp), existsSync);
const evidence = 'folder' in asked ? resolve(asked.folder) : '';

const say = (line: string): void => console.log(`crm walk: ${plain(line)}`);

/** Each step's outcome and pictures, kept in order; nothing is tried after the first that failed. */
class Steps implements Walk {
  readonly done: Step[] = [];
  #pictures: string[] = [];

  readonly picture = async (page: Page): Promise<void> => {
    const place = String(this.done.length + 1).padStart(2, '0');
    const file = `step-${place}-${String(this.#pictures.length + 1)}.png`;
    await page.screenshot({ path: join(evidence, file) });
    this.#pictures.push(file);
  };

  keep(name: string, status: Step['status'], detail: string): void {
    this.done.push({ name, status, detail, pictures: this.#pictures });
    this.#pictures = [];
    say(`${status.padEnd(11)} ${name}: ${detail}`);
  }

  readonly step: Walk['step'] = async (name, page, walk) => {
    if (this.done.some(({ status }) => status === 'fail')) {
      this.keep(name, 'not reached', 'an earlier step failed');
      return;
    }
    const [status, detail] = await walk().then(
      (said) => ['pass', said] as const,
      (error: unknown) => ['fail', String(error)] as const,
    );
    const seen = await this.picture(page).then(
      () => '',
      (error: unknown) => ` (no picture: ${String(error)})`,
    );
    this.keep(name, status, `${detail}${seen}`);
  };
}

/** One stop, whoever asks first: the end of the run, Ctrl-C, or a closed terminal. */
function stopOnce(started: Started): () => Promise<readonly string[]> {
  let stopping: Promise<readonly string[]> | undefined;
  const stop = async (): Promise<readonly string[]> => await (stopping ??= started.stop());
  // A closed terminal takes no more words; that must not end the clean-up.
  process.stdout.on('error', () => null);
  process.stderr.on('error', () => null);
  for (const [signal, code] of [
    ['SIGHUP', 129],
    ['SIGINT', 130],
    ['SIGTERM', 143],
  ] as const) {
    process.on(signal, () => {
      say('stopping: removing what this run made');
      void stop().then((left) => {
        for (const part of left) say(`not removed: ${part}`);
        process.exit(code);
      });
    });
  }
  return stop;
}

/** Every reason not to start: what is asked, the settings, Docker, then this machine. */
async function refusals(name: string, ports: Ports): Promise<readonly string[]> {
  const wrong = [...('refusal' in asked ? [asked.refusal] : []), ...wrongPlace(localEnvironment())];
  if (wrong.length > 0) return wrong;
  // Loaded only now: nothing of the copy is read before the settings have been judged.
  const { dockerElsewhere, refusalsFor } = await import('./questionnaire-practice-stack.ts');
  const elsewhere = dockerElsewhere();
  return elsewhere === undefined ? await refusalsFor(ports, name) : [elsewhere];
}

/** The copy, the browsers and the walk; whatever is started is left in `started`. */
async function walkIt(name: string, ports: Ports, started: Started, steps: Steps): Promise<void> {
  const { startCopy } = await import('./questionnaire-practice-stack.ts');
  const { fillCrm } = await import('./crm-walk-world.ts');
  const { walkCrm } = await import('./crm-walk.ts');
  say('building the private copy (a few minutes the first time)');
  const copy = await startCopy({ name, ports, evidence, started }, fillCrm);
  steps.keep('A private copy is built on this machine', 'pass', `on 127.0.0.1, ${name}`);
  const browser = await launchChromium({
    headless: !args.includes('--headed'),
    // Playwright's own handlers end the process before the rest is removed.
    handleSIGINT: false,
    handleSIGTERM: false,
    handleSIGHUP: false,
  });
  started.add('browser', async () => await browser.close());
  await walkCrm(browser, copy, steps);
  for (const [step, detail] of WAITS) steps.keep(step, 'waits', detail);
}

async function main(): Promise<number> {
  const name = `crm-walk-${randomUUID().slice(0, 8)}`;
  const ports = {
    pg: await sparePort(),
    auth: await sparePort(),
    api: await sparePort(),
    web: await sparePort(),
  };
  const refused = await refusals(name, ports);
  for (const refusal of refused) say(`refused: ${refusal}`);
  if (refused.length > 0) return 2;

  mkdirSync(evidence, { recursive: true });
  const steps = new Steps();
  const started = new Started();
  const stop = stopOnce(started);
  const head = runCommand('git', ['rev-parse', '--short=12', 'HEAD']).out.trim();
  try {
    await walkIt(name, ports, started, steps);
  } catch (error) {
    steps.keep('The run itself', 'fail', String(error));
  }
  const left = await stop();
  const gone = left.length === 0;
  const parts = gone ? 'containers, network, database, keys and processes' : left.join('; ');
  steps.keep('What the run made is removed', gone ? 'pass' : 'fail', parts);
  const page = writeReport(evidence, steps.done, head, ABOUT);
  const verdict = passed(steps.done);
  const passes = steps.done.filter(({ status }) => status === 'pass').length;
  say(
    `${verdict ? 'PASS' : 'FAIL'}: ${String(passes)} of ${String(steps.done.length)} steps passed: ${page}`,
  );
  return verdict ? 0 : 1;
}

process.exitCode = await main();
