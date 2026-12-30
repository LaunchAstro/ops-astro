// SPDX-License-Identifier: AGPL-3.0-only
//
// Two tabs of one client save at once (#2740): on one sample, and on the feedback. Both saves are
// seen waiting at the client's lock before it is let go. Each time one stands and the other is
// refused by name, whichever comes first. All made up.

import { describe, expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import { outcome, useClientsWorld } from '../authority/c32-clients-world.ts';
import { twoAtClientLock } from './questionnaire-pack-at-once.ts';
import { OK } from './questionnaire-pack-world.ts';
import { feedback, grade, packedClient, reviewOf } from './questionnaire-review-world.ts';

useClientsWorld();

const STALE = { status: 409, code: 'VERSION_STALE' };

describe.skipIf(serverUrl === undefined)('two tabs saving one voice review', () => {
  it.each([0, 1])('one save of a sample stands, made on revision %i', async (revision) => {
    const client = await packedClient(`Review Race Sample ${revision}`);
    if (revision === 1) expect(outcome(await grade(client))).toEqual(OK);
    const { token } = client.person;
    const fields = (verdict: string) => ({ expectedRevision: revision, verdict });
    const answers = await twoAtClientLock(
      client.clientId,
      async (api) => await grade(client, fields('sounds_like_us'), token, api),
      async (api) => await grade(client, fields('not_us'), token, api),
    );
    const outcomes = answers.map((answer) => outcome(answer));
    expect(outcomes.toSorted((x, y) => x.status - y.status)).toEqual([OK, STALE]);
    const verdict = answers[0]?.code === 'ok' ? 'sounds_like_us' : 'not_us';
    expect(await reviewOf(client)).toMatchObject({
      samples: [{ verdict, revision: revision + 1 }],
    });
  });

  it('one save of the feedback stands', async () => {
    const client = await packedClient('Review Race Feedback');
    const { token } = client.person;
    const answers = await twoAtClientLock(
      client.clientId,
      async (api) => await feedback(client, { whatWorks: 'One' }, token, api),
      async (api) => await feedback(client, { whatWorks: 'Other' }, token, api),
    );
    const outcomes = answers.map((answer) => outcome(answer));
    expect(outcomes.toSorted((x, y) => x.status - y.status)).toEqual([OK, STALE]);
    const whatWorks = answers[0]?.code === 'ok' ? 'One' : 'Other';
    expect(await reviewOf(client)).toMatchObject({ feedback: { whatWorks, revision: 1 } });
  });

  it('two samples saved at once both stand', async () => {
    const client = await packedClient('Review Race Two Samples');
    const { token } = client.person;
    const answers = await twoAtClientLock(
      client.clientId,
      async (api) => await grade(client, {}, token, api),
      async (api) => await grade(client, { sampleId: 'faq-1' }, token, api),
    );
    const outcomes = answers.map((answer) => outcome(answer));
    expect(outcomes).toEqual([OK, OK]);
  });
});
