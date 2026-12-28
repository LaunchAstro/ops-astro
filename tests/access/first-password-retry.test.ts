// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: First-password link replaced only when its mail provably never left: refused or lapsed sends replaced, an ask with no outcome never resent, at most five tokens
/* eslint-disable max-lines-per-function -- each case keeps its steps in one place */
//
// A first-password mail that provably never left is replaced. When every
// token a link has ended `failed` with proof nothing went (custody refused
// it, or its sender waited past the fence and never called), the next pass
// retires those tokens, so none of them can ever be spent, and mails one new
// link: one live token, and it sets the password. A mail that may have gone
// (an `asked` with no outcome) is never sent again, and a link stops being
// replaced after five tokens.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { deliverOwedPasswordLinks, type Custody } from '../../packages/core-custody/src/index.ts';
import { noDatabase, useClientLoginWorld, w } from './c39-c-world.ts';
import {
  attemptsOf,
  heardFor,
  made,
  pass,
  mailedLinkIn,
  teamAccepted,
  timing,
  tokensOf,
  workerOf,
  type Accepted,
} from './first-password-world.ts';
import { setWith, usePasswordRoute } from './first-password-route.ts';

useClientLoginWorld();
usePasswordRoute();

afterEach(() => {
  vi.restoreAllMocks();
});

/** A pass whose custody refuses every send before reaching the provider. */
async function refusedPass(worker: string) {
  const custody: Custody = {
    ...w.custody,
    dispatch: async () => await Promise.resolve({ kind: 'refused', started: false, code: 'X' }),
  };
  return await deliverOwedPasswordLinks(w.db.app, w.alpha, worker, {
    ...timing(),
    broker: { ...w.broker, custody },
  });
}

/** A pass whose sender is past the fence by the time it would call custody. */
async function lapsedPass(worker: string) {
  const custody: Custody = {
    ...w.custody,
    dispatch: async (ref, request, onPiece, admit, handoff) => {
      const now = Date.now();
      const monotonic = performance.now();
      vi.spyOn(Date, 'now').mockReturnValue(now + 120_000);
      vi.spyOn(performance, 'now').mockReturnValue(monotonic + 120_000);
      try {
        return await w.custody.dispatch(ref, request, onPiece, admit, handoff);
      } finally {
        vi.restoreAllMocks();
      }
    },
  };
  return await deliverOwedPasswordLinks(w.db.app, w.alpha, worker, {
    ...timing(),
    broker: { ...w.broker, custody },
  });
}

/** A worker, after a pass of its own has mailed every link earlier cases left owed. */
async function drained(): Promise<string> {
  const worker = await workerOf();
  expect(await pass(worker)).toMatchObject({ ok: true });
  return worker;
}

const live = async (accepted: Accepted): Promise<number> =>
  (await tokensOf(accepted)).filter((one) => !one.spent).length;

describe.skipIf(noDatabase)('a first-password mail that never left', () => {
  it('is replaced after custody refused it: the refused token retired, one new link mailed, and it sets the password', async () => {
    const worker = await drained();
    const team = await teamAccepted();
    await made(team);
    const from = w.provider.received.length;
    await refusedPass(worker);
    expect(heardFor(team.address, from)).toStrictEqual([]);
    expect(await attemptsOf(team)).toStrictEqual(['asked', 'failed']);
    expect(await pass(worker)).toStrictEqual({ ok: true, emails: 1 });
    expect(await tokensOf(team)).toMatchObject([{ spent: true }, { spent: false }]);
    expect(await live(team)).toBe(1);
    const { token } = mailedLinkIn(heardFor(team.address, from)[0]);
    expect(await setWith(token)).toStrictEqual({ status: 200, body: { passwordSet: true } });
    expect(await pass(worker)).toStrictEqual({ ok: true, emails: 0 });
  });

  it('is replaced after its sender waited past the fence and never called the provider', async () => {
    const worker = await drained();
    const team = await teamAccepted();
    await made(team);
    const from = w.provider.received.length;
    await lapsedPass(worker);
    expect(heardFor(team.address, from)).toStrictEqual([]);
    expect(await pass(worker)).toStrictEqual({ ok: true, emails: 1 });
    expect(await live(team)).toBe(1);
  });

  it('is never sent again when it may have gone: an ask with no outcome', async () => {
    const worker = await drained();
    const team = await teamAccepted();
    await made(team);
    expect(await pass(worker)).toStrictEqual({ ok: true, emails: 1 });
    // The outcome lost, as when the sender died after custody's call.
    await w.db.admin.execute(
      `delete from first_password_link_attempts a using password_reset_tokens t
        where t.id = a.token_id and t.login_id = $1 and a.state <> 'asked'`,
      [team.login],
    );
    expect(await pass(worker)).toStrictEqual({ ok: true, emails: 0 });
    expect(await tokensOf(team)).toHaveLength(1);
  });

  it('stops replacing a link after five tokens', async () => {
    const worker = await drained();
    const team = await teamAccepted();
    await made(team);
    for (let round = 0; round < 7; round += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one pass after another
      await refusedPass(worker);
    }
    expect(await tokensOf(team)).toHaveLength(5);
  });
});
