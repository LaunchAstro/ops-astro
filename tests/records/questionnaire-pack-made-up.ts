// SPDX-License-Identifier: AGPL-3.0-only
//
// A made-up brand voice pack (#2739): the thirteen parts and sixteen samples, two for each of
// eight jobs, with `marker` in every text a client could recognise, so a proof can search an
// answer, an audit row or an error for it. Nothing here is a real client's.

import { VOICE_PACK_PARTS, VOICE_V5 } from '../../packages/core-records/src/voice/index.ts';

const JOBS = [
  'website-page',
  'landing-page',
  'google-ads',
  'meta-ads',
  'social-organic',
  'email-enquirer',
  'print',
  'faq',
] as const;

export const madeUpParts = (marker: string): Record<string, unknown> =>
  Object.fromEntries(
    VOICE_PACK_PARTS.map(({ key, title }) => [key, `# ${title}\n\n${marker} ${key}\n`]),
  );

export const madeUpSamples = (marker: string): Record<string, unknown>[] =>
  JOBS.flatMap((job) =>
    [1, 2].map((place) => ({
      id: `${job}-${place}`,
      job,
      channel: 'A made-up channel',
      audience: 'A made-up reader',
      text: `${marker} ${job} ${place}`,
      why: `${marker} why ${job} ${place}`,
      from_levers: ['guide', 'compliance', 'donts'],
      source_ids: [VOICE_V5.questions[0]?.sourceId ?? ''],
    })),
  );

/** What a made-up client said, each line long enough to be quoted. */
export const MADE_UP_WORDS = [
  'We turn up when we said we would.',
  'Nobody should need a dictionary to hire a plumber.',
  'We would rather lose a job than guess at a price.',
] as const;

/** A portrait of that client, `marker` in its headline. */
export const madeUpPortrait = (marker: string, quotes: readonly string[] = MADE_UP_WORDS): string =>
  [
    `# ${marker}`,
    'A made-up trade with made-up manners.',
    '## What you care about',
    '- **Time.** You arrive.\n- **Plain words.** You explain.\n- **Fair prices.** You measure.',
    '## How you sound',
    'Short and dry.',
    '## What makes you the guide',
    'You have seen this pipe before.',
    '## In your own words',
    ...quotes.map((quote) => `> “${quote}”`),
  ].join('\n\n');

/** A well-formed publish naming no real source: what a probe sends beside a client's id. */
export const PACK_PROBE: Readonly<Record<string, unknown>> = {
  round: 0,
  fingerprint: '0'.repeat(64),
  parts: madeUpParts('A probe'),
  samples: madeUpSamples('A probe'),
};
