// SPDX-License-Identifier: AGPL-3.0-only
//
// The first-client gate where custody asks it: a client's invitation link, and
// a client's password reset. While the installation is made-up without the test
// mark, as production is provisioned, neither goes out and neither leaves a
// row. A teammate's still does, and so does a client's once the mark is back.

import { afterEach, describe, expect, it } from 'vitest';
import { requestPasswordReset } from '../../packages/core-custody/src/password-reset-request.ts';
import { markTestOnly } from '../../scripts/ops/test-mark.ts';
import { unmark } from '../support/test-mark.ts';
import {
  addressFor,
  as,
  c,
  codeOf,
  inviteLogin,
  noDatabase,
  placed,
  send,
  useClientLoginWorld,
  w,
} from './c39-c-world.ts';
import { clientAccepted, made, teamAccepted, type Accepted } from './first-password-world.ts';

useClientLoginWorld();

afterEach(async () => {
  if (!noDatabase) await markTestOnly(w.db.admin);
});

const counted = async (sql: string, params: unknown[] = []): Promise<number> =>
  (await w.db.admin.execute<{ n: number }>(`select count(*)::int as n from ${sql}`, params))[0]!.n;

const recordOf = (answer: unknown): string => String((answer as { recordId: string }).recordId);

async function resetRequests(login: Accepted): Promise<number> {
  await requestPasswordReset(w.db.app, [w.alpha, w.bravo], login.address);
  return await counted('password_reset_requests where login_id = $1', [login.login]);
}

describe.skipIf(noDatabase)('custody on a made-up installation without the test mark', () => {
  it("sends no client's invitation link: no token, no attempt, no mail; a teammate's goes", async () => {
    const client = await inviteLogin(c.admin, await placed());
    expect(codeOf(client)).toBe('applied');
    const team = await as(c.admin, 'invitation.create', {
      name: 'Tess Teammate',
      email: addressFor('unmarked-teammate'),
      role: 'member',
    });
    expect(codeOf(team)).toBe('applied');
    const mails = w.provider.outbox.length;
    const attempts = await counted('invitation_delivery_attempts');

    await unmark(w.db.admin);
    expect(await send(recordOf(client))).toStrictEqual({ ok: false, code: 'GATE_SHUT' });
    expect(await counted('enrolment_tokens where invitation_id = $1', [recordOf(client)])).toBe(0);
    expect(await counted('invitation_delivery_attempts')).toBe(attempts);
    expect(w.provider.outbox.length).toBe(mails);
    expect(await send(recordOf(team))).toMatchObject({ ok: true });

    await markTestOnly(w.db.admin);
    expect(await send(recordOf(client))).toMatchObject({ ok: true });
  });

  it("takes no client's password reset; a teammate's is taken", async () => {
    const client = await clientAccepted();
    await made(client);
    const team = await teamAccepted();
    await made(team);

    await unmark(w.db.admin);
    expect(await resetRequests(client)).toBe(0);
    expect(await resetRequests(team)).toBe(1);

    await markTestOnly(w.db.admin);
    expect(await resetRequests(client)).toBe(1);
  });
});
