// SPDX-License-Identifier: AGPL-3.0-only
//
// The questionnaire practice run, short of the run itself: it refuses to start beside a setting
// that names production or real mail, its made-up client's answers are ones the server takes and
// enough to submit both forms, a lost word is found, and its page carries no link's token.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { checkVoiceAnswer } from '../../packages/core-records/src/voice/check.ts';
import { VOICE_V5 } from '../../packages/core-records/src/voice/definition.ts';
import { voiceReadiness, type VoiceAnswer } from '../../packages/core-records/src/voice/rules.ts';
import { WEBSITE_V1 } from '../../packages/core-records/src/voice/website-definition.ts';
import { websiteReadiness } from '../../packages/core-records/src/voice/website-rules.ts';
import {
  answersOf,
  brandVoicePlan,
  lostAnswers,
  websitePlan,
} from './questionnaire-made-up-answers.ts';
import { wrongPlace } from './questionnaire-practice-refusals.ts';
import { pageOf, passed, type Step } from './questionnaire-practice-report.ts';

const ROOT = resolve(import.meta.dirname, '../..');
const scratch = mkdtempSync(join(tmpdir(), 'questionnaire-practice-'));
const evidence = join(scratch, 'evidence');

afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

/** The command as a person starts it, with a Docker that can start nothing. */
function command(settings: Readonly<Record<string, string>>): { code: number | null; out: string } {
  const run = spawnSync(
    process.execPath,
    ['tests/journey/questionnaire-practice-run.ts', '--evidence', evidence],
    {
      cwd: ROOT,
      encoding: 'utf8',
      env: { PATH: process.env['PATH'] ?? '', DOCKER: '/usr/bin/false', ...settings },
    },
  );
  return { code: run.status, out: `${run.stdout}${run.stderr}` };
}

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
      }),
    ).toStrictEqual([]);
  });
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
    const refused = plan.filter(
      ({ question, answer }) => !checkVoiceAnswer(WEBSITE_V1, answers, question.code, answer).ok,
    );
    expect(refused.map(({ question }) => question.code)).toStrictEqual([]);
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
