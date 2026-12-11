// SPDX-License-Identifier: AGPL-3.0-only
//
// What the website onboarding proofs add to `brand-voice-world.ts`: the questionnaire commands
// sent for the website form over the person route, a client's required website questions met
// through that route (each value chosen from the form's own rules, so a revealed question is met
// too), and the website records, links and submissions a refusal must leave alone. Every name,
// address and answer is made up.

import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import {
  WEBSITE_V1,
  websiteQuestionShows,
  websiteReadiness,
  type VoiceAnswers,
  type WebsiteQuestion,
} from '../../packages/core-records/src/voice/index.ts';
import type { Answer } from '../acceptance/world.ts';
import { as, harness, outcome } from '../authority/c32-clients-world.ts';
import { said, type Said } from './brand-voice-world.ts';

export const WEBSITE: string = 'website_onboarding';
export const WEBSITE_VERSION: string = WEBSITE_V1.version;

type Key = 'alpha' | 'bravo';

export const webCode = (sourceId: string): string => {
  const found = WEBSITE_V1.questions.find((question) => question.sourceId === sourceId);
  if (found === undefined) throw new Error(`no website question ${sourceId}`);
  return found.code;
};

/** The phone number question: one line, required. */
export const PHONE: string = webCode('w-facts-phone');
/** The logo link question, and the question that stands in for it when there is no logo. */
export const LOGO_LINK: string = webCode('w-link-logo');
export const LOGO_NONE: string = webCode('w-file-logo-none');
/** The ABN question, which the client's brand voice ABN is offered into. */
export const WEB_ABN: string = webCode('w-facts-abn');

export interface WebOptions {
  readonly token?: string;
  readonly key?: Key;
  readonly operationId?: string;
  readonly version?: unknown;
  readonly form?: unknown;
}

const caller = (options: WebOptions) => ({
  token: options.token ?? harness.world.ada.token,
  key: options.key ?? 'alpha',
});

/** `questionnaire.answer` for the website form over the person route. */
export const webAnswer = async (
  clientId: unknown,
  questionCode: unknown,
  value: unknown,
  options: WebOptions = {},
): Promise<Answer> => {
  const { token, key } = caller(options);
  return await as(
    '/questionnaire/answer',
    {
      operationId: options.operationId ?? randomUUID(),
      form: options.form ?? WEBSITE,
      clientId,
      version: options.version ?? WEBSITE_VERSION,
      questionCode,
      value,
    },
    token,
    key,
  );
};

/** `questionnaire.submit` for the website form over the person route. */
export const webSubmit = async (clientId: unknown, options: WebOptions = {}): Promise<Answer> => {
  const { token, key } = caller(options);
  return await as(
    '/questionnaire/submit',
    { operationId: options.operationId ?? randomUUID(), form: options.form ?? WEBSITE, clientId },
    token,
    key,
  );
};

/** `questionnaire.get` for the website form over the person route. */
export const webGet = async (
  clientId: unknown,
  options: WebOptions & { readonly snapshots?: boolean } = {},
): Promise<Answer> => {
  const { token, key } = caller(options);
  return await as(
    '/questionnaire/get',
    {
      form: options.form ?? WEBSITE,
      clientId,
      ...(options.snapshots === true ? { snapshots: true } : {}),
    },
    token,
    key,
  );
};

/** The website questionnaire a caller reads; the read must answer. */
export async function websiteOf(
  clientId: string,
  options: WebOptions & { readonly snapshots?: boolean } = {},
): Promise<Record<string, unknown>> {
  const read = await webGet(clientId, options);
  expect(outcome(read), `website questionnaire.get ${clientId}`).toEqual({
    status: 200,
    code: 'ok',
  });
  return read.body['questionnaire'] as Record<string, unknown>;
}

const LINK = 'https://drive.google.com/drive/folders/madeup';

/** A value that meets a required website question, chosen from its kind and control. */
function meeting(question: WebsiteQuestion): Said {
  if (question.linkHosts.length > 0) return said(LINK);
  if (question.control.kind === 'repeatable-fields')
    return said([question.control.fields.map((field) => `${field}: Made-up`).join('\n')]);
  switch (question.kind) {
    case 'yn':
      return said('No');
    case 'pick':
      return said(question.options[0]?.code ?? '');
    case 'tick':
      return said([question.options[0]?.code ?? '']);
    case 'likert':
      return said('3');
    case 'short':
    case 'line':
      return said('Made-up answer');
  }
}

/**
 * Every shown required website question met for a client through the route as `options`'
 * caller, looping while a met question reveals another; the answers held at the end. Questions
 * named in `skip` are left for the proof.
 */
export async function meetRequired(
  clientId: string,
  options: WebOptions,
  skip: readonly string[] = [],
): Promise<VoiceAnswers> {
  const held: Record<string, VoiceAnswers[string]> = {};
  for (let round = 0; round < 6; round += 1) {
    const due = dueOf(held, skip);
    if (due.length === 0) break;
    for (const question of due) {
      const value = meeting(question);
      // oxlint-disable-next-line no-await-in-loop -- one answer after another, as a client types
      const saved = await webAnswer(clientId, question.code, value, options);
      expect(outcome(saved), `meet ${question.sourceId}`).toEqual({ status: 200, code: 'ok' });
      held[question.code] = value as VoiceAnswers[string];
    }
  }
  return held;
}

/** The shown required questions not yet met by `held`, less those named in `skip`. */
function dueOf(held: VoiceAnswers, skip: readonly string[]): readonly WebsiteQuestion[] {
  if (websiteReadiness(WEBSITE_V1, held).remaining === 0) return [];
  return WEBSITE_V1.questions.filter(
    (question) =>
      question.required &&
      question.fallbackFor === null &&
      !skip.includes(question.code) &&
      held[question.code] === undefined &&
      websiteQuestionShows(WEBSITE_V1, held, question.code),
  );
}

/** The website records and links a client has, counted from the tables. */
export async function websiteCounts(
  clientId: string,
): Promise<{ readonly records: number; readonly links: number }> {
  const [row] = await harness.world.db.admin.execute<{ records: number; links: number }>(
    `select count(distinct l.to_record_id)::int as records, count(l.id)::int as links
       from public.record_links l
      where l.link_type = $2 and l.from_record_id = $1`,
    [clientId, WEBSITE],
  );
  return { records: row?.records ?? -1, links: row?.links ?? -1 };
}

/** A client's submissions of one form, counted from the table itself. */
export async function formSubmissions(clientId: string, form: string): Promise<number> {
  const [row] = await harness.world.db.admin.execute<{ readonly n: number }>(
    `select count(*)::int as n from public.questionnaire_submissions
      where client_id = $1 and form = $2`,
    [clientId, form],
  );
  return row?.n ?? -1;
}

/** Every questionnaire row of every business as one digest per table: a refusal leaves each. */
export const formsStored = async (): Promise<readonly unknown[]> =>
  await Promise.all(
    (
      [
        'records',
        'record_links',
        'record_field_changes',
        'record_types',
        'field_defs',
        'questionnaire_submissions',
      ] as const
    ).map(
      async (table) =>
        await harness.world.db.admin.execute(
          `select md5(coalesce(string_agg(t::text, '|' order by t::text), '')) as digest
             from public.${table} t`,
        ),
    ),
  );
