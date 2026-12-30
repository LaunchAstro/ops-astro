// SPDX-License-Identifier: AGPL-3.0-only
//
// The page the practice run leaves (`questionnaire-practice-run.ts`): each step in plain words,
// passed, failed, waiting on another change or not reached, with its picture beside it. Nothing
// on it can open anything: a link's token is taken out of every line, and what it opened is gone.

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { redact } from './redact.ts';

export type StepStatus = 'pass' | 'fail' | 'waits' | 'not reached';

export interface Step {
  readonly name: string;
  readonly status: StepStatus;
  readonly detail: string;
  /** Picture files beside the page. */
  readonly pictures: readonly string[];
}

/** A line with no credential in it: signed tokens, held secrets, and a mailed link's token. */
export const plain = (text: string): string => redact(text).replaceAll(/#[\w-]{20,}/gu, '#<link>');

const escaped = (text: string): string =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');

const SAYS: Readonly<Record<StepStatus, string>> = {
  pass: 'Pass',
  fail: 'Fail',
  waits: 'Waits',
  'not reached': 'Not reached',
};

/** The run passes when every step it reached passed and none was left unreached. */
export const passed = (steps: readonly Step[]): boolean =>
  steps.some((step) => step.status === 'pass') &&
  steps.every((step) => step.status === 'pass' || step.status === 'waits');

/** What a run's page calls the run, and what the run was made with. */
export interface About {
  readonly title: string;
  readonly madeWith: string;
}

const QUESTIONNAIRE: About = {
  title: 'Client questionnaire practice run',
  madeWith: 'Made-up client, mock mail, private copy on this machine.',
};

export function pageOf(
  steps: readonly Step[],
  head: string,
  at: string,
  about: About = QUESTIONNAIRE,
): string {
  const count = (status: StepStatus): number =>
    steps.filter((step) => step.status === status).length;
  const rows = steps.map(
    (step, index) => `<li class="${step.status.replaceAll(' ', '-')}">
<h2>${String(index + 1)}. ${escaped(step.name)} <span>${SAYS[step.status]}</span></h2>
<p>${escaped(plain(step.detail))}</p>
${step.pictures.map((file) => `<a href="${escaped(file)}"><img src="${escaped(file)}" alt="${escaped(step.name)}"></a>`).join('\n')}
</li>`,
  );
  return `<!doctype html>
<html lang="en-AU"><head><meta charset="utf-8"><title>${escaped(about.title)}</title>
<style>
body{font:16px/1.5 system-ui,sans-serif;max-width:56rem;margin:2rem auto;padding:0 1rem;color:#1d1d1f}
ol{list-style:none;padding:0}li{border-top:1px solid #d2d2d7;padding:1rem 0}
h2{font-size:1.1rem;margin:0}h2 span{float:right}
.pass span{color:#1a7f37}.fail span{color:#b42318}.waits span,.not-reached span{color:#8a6100}
img{max-width:100%;border:1px solid #d2d2d7;margin-top:.5rem}
</style></head><body>
<h1>${escaped(about.title)}: ${passed(steps) ? 'pass' : 'fail'}</h1>
<p>${String(count('pass'))} passed, ${String(count('fail'))} failed, ${String(count('waits'))} waiting on another change, ${String(count('not reached'))} not reached. ${escaped(about.madeWith)} Version ${escaped(head)}, ${escaped(at)}.</p>
<ol>
${rows.join('\n')}
</ol></body></html>
`;
}

/** Write the page and the same steps as data; answers the page's path. */
export function writeReport(
  folder: string,
  steps: readonly Step[],
  head: string,
  about?: About,
): string {
  const at = new Date().toISOString();
  const page = join(folder, 'index.html');
  writeFileSync(page, pageOf(steps, head, at, about));
  const data = steps.map((step) => ({ ...step, detail: plain(step.detail) }));
  writeFileSync(
    join(folder, 'steps.json'),
    `${JSON.stringify({ head, at, passed: passed(steps), steps: data }, null, 2)}\n`,
  );
  return page;
}
