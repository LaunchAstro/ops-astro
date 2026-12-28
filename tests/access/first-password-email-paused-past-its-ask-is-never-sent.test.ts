// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: Send deadline (#3317): a first-password email that reaches custody after its place under the email ceiling has ended is never sent; the attempt is recorded failed, and the next pass mails one on a new token.
//
// A first-password email holds a place under `email.send`'s one ceiling, as an
// invitation's does, until custody's timeout and a grace have passed since its
// `asked`. One that waited on its way out past that bound, after its own fence
// passed it, would go out beside the email that took its place. Custody is told
// when the place ends (#3317), so it is never sent, the attempt says so, and
// the link is still owed: the next pass mails one, on a new token.

import { expect, it } from 'vitest';
import { IN_FLIGHT_GRACE_MS } from '../../packages/core-custody/src/email-class.ts';
import { TEST_EMAIL_SEND } from '../broker/email-world.ts';
import { custodyAhead } from '../broker/custody-clock-ahead.ts';
import { noDatabase, useClientLoginWorld, w } from './c39-c-world.ts';
import {
  attemptsOf,
  heardFor,
  made,
  pass,
  teamAccepted,
  tokensOf,
  workerOf,
} from './first-password-world.ts';

useClientLoginWorld();

it.skipIf(noDatabase)(
  'a first-password email that reaches custody after its place has ended is never sent, and the next pass mails one',
  async () => {
    const worker = await workerOf();
    const team = await teamAccepted();
    await made(team);
    const from = w.provider.received.length;
    const late = await custodyAhead(
      TEST_EMAIL_SEND.timeoutMs + IN_FLIGHT_GRACE_MS,
      async () => await pass(worker),
    );
    expect(late).toStrictEqual({ ok: true, emails: 0 });
    expect(heardFor(team.address, from)).toStrictEqual([]);
    expect(await attemptsOf(team)).toStrictEqual(['asked', 'failed']);

    expect(await pass(worker)).toStrictEqual({ ok: true, emails: 1 });
    expect(heardFor(team.address, from)).toHaveLength(1);
    expect(await attemptsOf(team)).toStrictEqual(['asked', 'failed', 'asked', 'accepted']);
    expect(await tokensOf(team)).toMatchObject([{ spent: true }, { spent: false }]);
  },
);
