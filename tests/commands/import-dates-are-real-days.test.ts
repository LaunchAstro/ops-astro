// SPDX-License-Identifier: AGPL-3.0-only
//
// #3816: a date sent with a voice app copy, or with a client's written request for model use, is a
// day the calendar has and an instant the database takes. Each was read by `Date.parse` alone or
// by a check of its own: 30 February was kept as 2 March, and the year zero or a zone of 16 hours
// passed the dry run and failed the real one. The shape is judged before the database is asked, so
// the transaction here answers only the client's privacy row and says when it was reached.

import { describe, expect, it } from 'vitest';
import { setClientPrivacy } from '../../packages/core-commands/src/commands/client-privacy-write.ts';
import type { CommandContext } from '../../packages/core-commands/src/commands/context.ts';
import type { HandlerOutcome } from '../../packages/core-commands/src/commands/outcome.ts';
import { importQuestionnaire } from '../../packages/core-commands/src/commands/questionnaire-import.ts';
import { pastInstantOf, type TenantQuery } from '../../packages/core-records/src/index.ts';
import { prepareWebsiteImport } from '../../packages/core-records/src/voice/website-import.ts';
import { receipt } from '../records/voice-import-sections-world.ts';
import { websiteSection } from '../records/website-import-world.ts';

const CLIENT = '11111111-1111-4111-8111-111111111111';
const REACHED = 'the database was asked';
const context = { session: { actorId: CLIENT } } as unknown as CommandContext;

const unread = {
  businessId: CLIENT,
  query: () => Promise.reject(new Error(REACHED)),
} as unknown as TenantQuery;

interface Refusal {
  readonly code: string;
  readonly names: readonly string[];
}

/** The refusal's code and names, or `REACHED` once the value passed on to the database. */
async function judged(run: () => Promise<unknown>): Promise<unknown> {
  try {
    const answer = (await run()) as { readonly refusal?: Refusal };
    return answer.refusal === undefined
      ? 'answered'
      : { code: answer.refusal.code, names: answer.refusal.names };
  } catch (error) {
    if (error instanceof Error && error.message === REACHED) return REACHED;
    throw error;
  }
}

const imported = async (body: object): Promise<HandlerOutcome> =>
  await importQuestionnaire(unread, context, {
    command: 'questionnaire.import',
    operationId: CLIENT,
    clientId: CLIENT,
    spaceCode: 'space-made-up',
    ...body,
  } as never);

const submission = async (at: string, apply?: boolean): Promise<HandlerOutcome> =>
  await imported({
    version: 'voice-2026-10-22-v5',
    answers: { q_9b3091711feb: { main: 'Made Up Pty Ltd', followup: '', note: '' } },
    submittedAt: at,
    referenceCount: 0,
    apply,
  });

const website = async (at: string): Promise<unknown> => {
  const section = websiteSection();
  return await prepareWebsiteImport(unread, CLIENT, {
    ...section,
    submission: { ...section.submission, submittedAt: at },
  });
};

const DATES: readonly (readonly [string, string])[] = [
  ['30 February', '2026-02-30T03:04:05Z'],
  ['29 February of a common year', '2026-02-29T03:04:05Z'],
  ['31 April', '2026-04-31T03:04:05+10:00'],
  ['the year zero', '0000-06-01T00:00:00Z'],
  ['an instant whose UTC year is zero', '0001-01-01T00:00:00+10:00'],
  ['a zone of 16 hours', '2026-01-02T00:00:00+16:00'],
  ['a zone of 16 hours the other way', '2026-01-02T00:00:00-16:00'],
  ['an hour past midnight', '2026-01-02T24:00:01Z'],
  ['a time to come', '2999-01-01T00:00:00Z'],
];

describe('a date in a voice app copy', () => {
  it.each(DATES)('%s is refused on a submission, dry run and apply alike', async (_name, at) => {
    const refusal = { code: 'FIELD_VALUE_INVALID', names: ['submittedAt'] };
    expect(await judged(() => submission(at))).toStrictEqual(refusal);
    expect(await judged(() => submission(at, true))).toStrictEqual(refusal);
  });

  it.each(DATES)('%s is refused on a consent, dry run and apply alike', async (_name, at) => {
    for (const field of ['acceptedAt', 'recordedAt'] as const) {
      const consents = [receipt(1, { [field]: at })];
      const refusal = { code: 'FIELD_VALUE_INVALID', names: [`consents.${field}`] };
      // oxlint-disable-next-line no-await-in-loop -- one receipt's two dates, one after the other
      expect(await judged(() => imported({ consents }))).toStrictEqual(refusal);
      // oxlint-disable-next-line no-await-in-loop -- the same receipt, applied
      expect(await judged(() => imported({ consents, apply: true }))).toStrictEqual(refusal);
    }
  });

  it.each(DATES)('%s is refused on a website submission', async (_name, at) => {
    expect(await judged(() => website(at))).toStrictEqual({
      code: 'FIELD_VALUE_INVALID',
      names: ['website.submission.submittedAt'],
    });
  });

  it.each([
    '2024-02-29T03:04:05Z',
    '2026-10-11T04:05:06.123456Z',
    '2026-10-11T04:05:06+15:59',
    '2026-10-11T24:00:00Z',
    // The website check once refused years 1 to 99 alone; the three now agree.
    '0001-01-01T00:00:00Z',
    '0099-12-31T23:59:59Z',
  ])('%s passes all three checks', async (at) => {
    expect(await judged(() => submission(at))).toBe(REACHED);
    expect(await judged(() => imported({ consents: [receipt(1, { acceptedAt: at })] }))).toBe(
      REACHED,
    );
    expect(await judged(() => website(at))).toBe(REACHED);
  });
});

describe('a consent list with one bad date', () => {
  const good = receipt(1);
  const bad = receipt(2, { acceptedAt: '2026-02-30T03:04:05Z' });

  it.each([
    ['last', [good, bad]],
    ['first', [bad, good]],
  ])('is refused whole when the bad receipt is %s', async (_where, consents) => {
    const refusal = { code: 'FIELD_VALUE_INVALID', names: ['consents.acceptedAt'] };
    expect(await judged(() => imported({ consents }))).toStrictEqual(refusal);
    expect(await judged(() => imported({ consents, apply: true }))).toStrictEqual(refusal);
    expect(await judged(() => imported({ consents: [good] }))).toBe(REACHED);
  });
});

describe('the instant kept for a real date', () => {
  it.each([
    ['2026-10-11T04:05:06Z', '2026-10-11T04:05:06.000Z'],
    ['2026-10-11T04:05:06.123456Z', '2026-10-11T04:05:06.123Z'],
    ['2026-10-11T04:05:06+10:30', '2026-10-10T17:35:06.000Z'],
    ['2026-10-11T20:05:06-08:00', '2026-10-12T04:05:06.000Z'],
    ['2026-10-11T24:00:00Z', '2026-10-12T00:00:00.000Z'],
    ['2024-02-29T00:00:00+10:00', '2024-02-28T14:00:00.000Z'],
  ])('%s is %s', (sent, kept) => {
    expect(pastInstantOf(sent)?.toISOString()).toBe(kept);
  });
});

/** A transaction that answers the client's settings, all off, once; the next query rejects. */
const privacyOff = (): TenantQuery => {
  let asked = 0;
  return {
    businessId: CLIENT,
    query: () => {
      asked += 1;
      return asked === 1
        ? Promise.resolve([
            {
              modelEgress: false,
              providers: [],
              handlesHealth: false,
              noAgentEdits: false,
            },
          ])
        : Promise.reject(new Error(REACHED));
    },
  } as unknown as TenantQuery;
};

const switchOn = async (requestedOn: string): Promise<HandlerOutcome> =>
  await setClientPrivacy(privacyOff(), context, {
    command: 'client.set_privacy',
    operationId: CLIENT,
    clientId: CLIENT,
    modelEgress: true,
    providers: ['replay'],
    handlesHealth: false,
    noAgentEdits: false,
    requestedBy: 'Made Up',
    requestedOn,
    requestLink: 'https://files.example.test/made-up.pdf',
  } as never);

describe('the day of a client’s written request', () => {
  it.each(['0000-06-01', '2026-02-30', '2026-13-01', '2026-06-01T00:00:00Z'])(
    '%s is refused',
    async (day) => {
      expect(await judged(() => switchOn(day))).toStrictEqual({
        code: 'CLIENT_REQUEST_REQUIRED',
        names: ['requestedBy', 'requestedOn', 'requestLink'],
      });
    },
  );

  // A day to come is taken here, as it always was: only the calendar is asked.
  it.each(['2024-02-29', '2026-06-01', '2999-01-01'])('%s is taken', async (day) => {
    expect(await judged(() => switchOn(day))).toBe(REACHED);
  });
});
