// SPDX-License-Identifier: AGPL-3.0-only
//
// Harbour Physio's made-up voice pack, as `voice_pack.get` answers it: thirteen parts, one with
// a table and one with a link to another, and sixteen samples. Nobody's real words.

import type { VoicePackGetResult } from '../../packages/core-wire/src/index.ts';
import { VOICE_PACK_PARTS } from '../../packages/core-records/src/voice/pack-shape.ts';
import { HARBOUR } from './made-up-access.ts';

const TONE = `---
lever: tone
status: draft
---
# Tone & personality

## The one-line read
Calm, plain and on your side, like a physio who has seen this before.

## Dials
| Dial | Score | Read |
|---|---|---|
| Formal or relaxed | 4 | lean **relaxed** |
| Serious or playful | 2 | lean serious |

---

## Names
See [[07-do-and-dont-say]] for what we never call people.
`;

const JOBS = [
  [
    'website-page',
    'Website',
    'You should be able to pick up your kids without thinking about your back.',
  ],
  [
    'landing-page',
    'Landing page',
    'Book a first visit this week.\nLeave with a plan you can follow at home.',
  ],
  ['google-ads', 'Search', 'Back pain? See a physio in Manly this week.'],
  ['meta-ads', 'Feed', 'Two flights of stairs should not be the hard part of your day.'],
  ['social-organic', 'Social', 'Three stretches for a long drive. Save this one.'],
  [
    'email-enquirer',
    'Email',
    'Thanks for getting in touch. Here is what a first visit looks like.',
  ],
  ['print', 'Flyer', 'Move well again. Walk in or call.'],
  ['faq', 'Website', 'No, you do not need a referral.'],
] as const;

export const HARBOUR_PACK: VoicePackGetResult = {
  ok: true,
  clientId: HARBOUR.clientId,
  standing: 'ready_for_review',
  refinementsLeft: 3,
  portrait: null,
  packReview: null,
  pack: {
    packId: 'made-up-pack',
    version: 'voice-2026-10-22-v5',
    round: 0,
    publishedAt: '2026-12-20T03:00:00.000Z',
    parts: Object.fromEntries(
      VOICE_PACK_PARTS.map(({ key, title }) => [
        key,
        key === 'tone'
          ? TONE
          : key === 'overrides'
            ? ''
            : `# ${title}\n\nWhat Harbour Physio says here.\n\n- Say what happens next.\n- Keep it short.\n`,
      ]),
    ),
    samples: JOBS.flatMap(([job, channel, text]) =>
      [1, 2].map((place) => ({
        id: `${job}-${String(place)}`,
        job,
        channel,
        audience: place === 1 ? 'New patients' : 'Returning patients',
        text,
        why: 'It names the moment, then says what to do.',
      })),
    ),
  },
};
