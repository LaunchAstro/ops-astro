// SPDX-License-Identifier: AGPL-3.0-only
//
// The questionnaire practice run, short of the run itself: it refuses to start beside a setting
// that names production or real mail, its made-up client's answers are ones the server takes and
// enough to submit both forms, a lost word is found, and its page carries no link's token.

import { spawn, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { checkVoiceAnswer } from '../../packages/core-records/src/voice/check.ts';
import { VOICE_V5 } from '../../packages/core-records/src/voice/definition.ts';
import { voiceReadiness, type VoiceAnswer } from '../../packages/core-records/src/voice/rules.ts';
import { WEBSITE_V1 } from '../../packages/core-records/src/voice/website-definition.ts';
import {
  websiteProgress,
  websiteReadiness,
} from '../../packages/core-records/src/voice/website-rules.ts';
import {
  answersOf,
  brandVoicePlan,
  lostAnswers,
  websitePlan,
} from './questionnaire-made-up-answers.ts';
import { formsOf, sectionToLose } from './questionnaire-practice-form.ts';
import { toRefuse } from './questionnaire-practice-recovery.ts';
import { wrongPlace } from './questionnaire-practice-refusals.ts';
import { endProcess, Started } from './questionnaire-practice-sign-in.ts';
import { pageOf, passed, type Step } from './questionnaire-practice-report.ts';

const ROOT = resolve(import.meta.dirname, '../..');
const scratch = mkdtempSync(join(tmpdir(), 'questionnaire-practice-'));
const evidence = join(scratch, 'evidence');

afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

/** The command as a person starts it, with a Docker that can start nothing. */
function command(
  settings: Readonly<Record<string, string>>,
  folder: readonly string[] = [evidence],
): { code: number | null; out: string } {
  const run = spawnSync(
    process.execPath,
    ['tests/journey/questionnaire-practice-run.ts', '--evidence', ...folder],
    {
      cwd: ROOT,
      encoding: 'utf8',
      env: { PATH: process.env['PATH'] ?? '', DOCKER: '/usr/bin/false', ...settings },
    },
  );
  return { code: run.status, out: `${run.stdout}${run.stderr}` };
}

/** Node's own flag for a proxy, in the forms Node takes it. */
const PROXIED: [string, string][] = [
  ['NODE_OPTIONS', '--use-env-proxy'],
  ['NODE_OPTIONS', '--max-old-space-size=4096 --use_env_proxy'],
  ['NODE_OPTIONS', '"--use-env-proxy"'],
];

describe('the practice run refuses the wrong place before it starts anything', () => {
  it('stops at a hosted database and at real mail, naming the setting and never its value', () => {
    const run = command({
      DATABASE_URL: 'postgres://app:made-up-word@example.test:5432/postgres',
      MAIL_DELIVERY: 'resend',
    });
    expect(run.code).toBe(2);
    expect(run.out).toContain('DATABASE_URL names an address that is not on this machine');
    expect(run.out).toContain('MAIL_DELIVERY is set to send real mail');
    expect(run.out).not.toContain('made-up-word');
    expect(run.out).not.toContain('example.test');
    expect(existsSync(evidence)).toBe(false);
  }, 30_000);

  it.each([
    ['GOTRUE_URL', 'https://project.example.test/auth/v1'],
    ['DATABASE_ADMIN_URL', 'postgres://postgres@127.0.0.1:5432/x?host=db.example.test'],
    ['DATABASE_ADMIN_URL', 'postgres://postgres@127.0.0.1:5432,db.example.test:5432/x'],
    ['DATABASE_URL', 'not an address'],
    ['RESEND_API_KEY', 'made-up'],
    ['SUPABASE_SERVICE_KEY', 'made-up'],
    ['OPS_ENVIRONMENT', 'production'],
    ['OPS_ENVIRONMENT', 'staging'],
    ['DOCKER_HOST', 'ssh://someone@example.test'],
    ['DOCKER_HOST', 'tcp://elsewhere.example.test:2375'],
    ['DOCKER_HOST', 'tcp://127.0.0.1:2375'],
    ['NODE_USE_ENV_PROXY', '1'],
    ...PROXIED,
    ['MAIL_DELIVERY', 'on'],
  ])('refuses %s set to %s', (name, value) => {
    const refusals = wrongPlace({ [name]: value });
    expect(refusals).toHaveLength(1);
    expect(refusals[0]).toContain(name);
    expect(refusals[0]).not.toContain(value);
  });

  it('starts beside no settings, and beside a local stack of this machine', () => {
    expect(wrongPlace({})).toStrictEqual([]);
    expect(
      wrongPlace({
        DATABASE_URL: 'postgres://app:x@127.0.0.1:54390/local',
        GOTRUE_URL: 'http://127.0.0.1:54391',
        MAIL_DELIVERY: 'mock',
        DOCKER_HOST: 'unix:///var/run/docker.sock',
        NODE_OPTIONS: '--max-old-space-size=4096 --no-use-env-proxy',
      }),
    ).toStrictEqual([]);
  });
});

describe('the practice run refuses another Docker, and a folder it would write over', () => {
  it('stops at a Docker whose own settings name another machine, having asked it nothing else', () => {
    const asked = join(scratch, 'asked');
    const docker = join(scratch, 'docker');
    writeFileSync(docker, `#!/bin/sh\necho "$@" >> '${asked}'\necho ssh://someone@example.test\n`);
    chmodSync(docker, 0o700);
    const run = command({ DOCKER: docker });
    expect(run.code).toBe(2);
    expect(run.out).toContain('Docker is set to a machine other than this one');
    expect(readFileSync(asked, 'utf8').trim().split('\n')).toStrictEqual([
      'context inspect --format {{.Endpoints.docker.Host}}',
    ]);
    expect(existsSync(evidence)).toBe(false);
  }, 30_000);

  it('stops at an evidence folder left out, or there already, and writes nothing in it', () => {
    const there = join(scratch, 'there');
    mkdirSync(there);
    expect(command({}, [])).toMatchObject({
      code: 2,
      out: expect.stringContaining('--evidence names no folder'),
    });
    expect(command({}, [there])).toMatchObject({
      code: 2,
      out: expect.stringContaining('is there already'),
    });
    expect(readdirSync(there)).toStrictEqual([]);
  }, 30_000);
});

describe('taking the private copy down', () => {
  it('goes newest first, names a part that fails or hangs, and still stops the rest', async () => {
    const went: string[] = [];
    const started = new Started(50);
    started.add('first', () => void went.push('first'));
    started.add('hangs', async () => await new Promise<void>(() => {}));
    started.add('fails', () => {
      throw new Error('will not go');
    });
    started.add('last', () => void went.push('last'));
    const left = await started.stop();
    expect(went).toStrictEqual(['last', 'first']);
    expect(left).toStrictEqual(['fails: Error: will not go', 'hangs: Error: it took too long']);
  });

  it('stops at once a part that starts while the run is stopping, and lets no more start', async () => {
    const went: string[] = [];
    const started = new Started();
    await started.stop();
    expect(() => {
      started.add('late', () => void went.push('late'));
    }).toThrow('the run is stopping');
    expect(went).toStrictEqual(['late']);
  });

  it('makes a process go that will not when asked', async () => {
    const script =
      "process.on('SIGTERM', () => {}); console.log('up'); setInterval(() => {}, 1000)";
    const child = spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'pipe', 'ignore'] });
    await new Promise((up) => {
      child.stdout.once('data', up);
    });
    await endProcess(child, false, 0.5);
    expect(child.signalCode).toBe('SIGKILL');
  });
});

describe('taking the private copy down beside a Docker that hangs', () => {
  it('gives up a Docker call that does not answer, names the part, and still takes the rest down', async () => {
    const asked = join(scratch, 'asked-to-remove');
    const docker = join(scratch, 'docker-that-hangs');
    // Hangs for whatever names the sign-in container; any other name it holds nothing of.
    writeFileSync(
      docker,
      `#!/bin/sh\necho "$*" >> '${asked}'\ncase "$*" in *made-up-auth*) exec sleep 60 ;; esac\n`,
    );
    chmodSync(docker, 0o700);
    vi.resetModules();
    vi.stubEnv('DOCKER', docker);
    try {
      const fresh = await import('./questionnaire-practice-sign-in.ts');
      const started = new fresh.Started();
      started.add('database container', () => fresh.removeNamed('container', 'made-up-pg', 5000));
      started.add('network', () => fresh.removeNamed('network', 'made-up-net', 5000));
      started.add('sign-in container', () => fresh.removeNamed('container', 'made-up-auth', 500));
      const began = Date.now();
      expect(await started.stop()).toStrictEqual([
        'sign-in container: Error: docker ps: no answer within 0.5 s',
      ]);
      expect(Date.now() - began).toBeLessThan(20_000);
      const calls = readFileSync(asked, 'utf8');
      expect(calls).toContain('made-up-net');
      expect(calls).toContain('made-up-pg');
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  }, 30_000);
});

describe("the made-up client's answers", () => {
  it('fill the brand voice form past what a submit needs, each one the server takes', () => {
    const plan = brandVoicePlan(VOICE_V5);
    const answers = answersOf(plan);
    expect(voiceReadiness(VOICE_V5, answers)).toMatchObject({ ready: true });
    const refused = plan.filter(
      ({ question, answer }) => !checkVoiceAnswer(VOICE_V5, answers, question.code, answer).ok,
    );
    expect(refused.map(({ question }) => question.code)).toStrictEqual([]);
  });

  it('fill every question the website form requires, each one the server takes', () => {
    const plan = websitePlan();
    const answers = answersOf(plan);
    expect(websiteReadiness(WEBSITE_V1, answers)).toMatchObject({ ready: true, missingLinks: [] });
    // The card's count, which the run compares with the answers typed.
    expect(websiteProgress(WEBSITE_V1, answers).answered).toBe(plan.length);
    const refused = plan.filter(
      ({ question, answer }) => !checkVoiceAnswer(WEBSITE_V1, answers, question.code, answer).ok,
    );
    expect(refused.map(({ question }) => question.code)).toStrictEqual([]);
  });

  it('hold one to refuse in each form, whose other words the server takes', () => {
    for (const form of Object.values(formsOf('made-up-client'))) {
      const { asked, words } = toRefuse(form, sectionToLose(form));
      expect(words).not.toBe(asked.answer.main);
      const typed = { ...asked.answer, main: words };
      expect(
        checkVoiceAnswer(form.definition, answersOf(form.plan), asked.question.code, typed),
      ).toMatchObject({ ok: true });
    }
  });

  it('are compared word for word with what was kept, so a missing or changed one is named', () => {
    const plan = brandVoicePlan(VOICE_V5);
    const kept: Record<string, VoiceAnswer> = { ...answersOf(plan) };
    expect(lostAnswers(plan, kept)).toStrictEqual([]);
    const [first, second] = plan.map(({ question }) => question.code) as [string, string];
    delete kept[first];
    kept[second] = { main: 'Made-up', followup: '', note: '' };
    expect(lostAnswers(plan, kept)).toStrictEqual([first, second]);
  });
});

const step = (status: Step['status'], detail = ''): Step => ({
  name: `A step that is ${status}`,
  status,
  detail,
  pictures: [],
});

describe('the page of steps', () => {
  it('passes only when every step passed or waits on another change', () => {
    expect(passed([step('pass'), step('waits')])).toBe(true);
    expect(passed([step('pass'), step('fail')])).toBe(false);
    expect(passed([step('pass'), step('not reached')])).toBe(false);
    expect(passed([])).toBe(false);
  });

  it("shows a failure's words with no link token in them", () => {
    const token = 'A'.repeat(43);
    const page = pageOf(
      [step('fail', `goto http://127.0.0.1:1/enrol/#${token} <b>failed</b>`)],
      'abc',
      'now',
    );
    expect(page).toContain('practice run: fail');
    expect(page).toContain('/enrol/#&lt;link&gt; &lt;b&gt;failed&lt;/b&gt;');
    expect(page).not.toContain(token);
  });
});
