// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: First-password link spent: sets a team or client password once, refuses a replay, an ended login and a link past 72 hours, keeps reset tokens to 30 minutes and binds a token to its own login
/* eslint-disable max-lines-per-function -- each case keeps its steps in one place */
//
// The mailed first-password link, spent on `POST /api/password/set` as the
// password page sends it: it sets the login's password once, through custody
// at the provider's admin update; a second use, a link past its 72 hours and
// the link of a login ended since it was mailed are each refused as an
// unusable link, with nothing spent and the provider never asked. A reset
// token keeps its 30 minutes, and a token can name only its own login's link.

import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { as, c, codeOf, noDatabase, useClientLoginWorld, w } from './c39-c-world.ts';
import {
  clientAccepted,
  heardFor,
  made,
  pass,
  mailedLinkIn,
  teamAccepted,
  tokensOf,
  workerOf,
  type Accepted,
} from './first-password-world.ts';
import { askedFor, SET_BODY, setWith, usePasswordRoute } from './first-password-route.ts';

useClientLoginWorld();
usePasswordRoute();

/** A made login's mailed link: its token, from the mail the provider received. */
async function mailed(accepted: Accepted): Promise<string> {
  const worker = await workerOf(accepted.business);
  await pass(worker, accepted.business);
  await made(accepted);
  const from = w.provider.received.length;
  expect(await pass(worker, accepted.business)).toMatchObject({ ok: true, emails: 1 });
  return mailedLinkIn(heardFor(accepted.address, from)[0]).token;
}

const INVALID = { status: 401, body: { code: 'RESET_LINK_INVALID' } };

describe.skipIf(noDatabase)('the first-password link, spent on the password route', () => {
  it("sets a teammate's first password once at the provider; a second use is refused and asks nothing", async () => {
    const team = await teamAccepted();
    const token = await mailed(team);
    expect(await setWith(token)).toStrictEqual({ status: 200, body: { passwordSet: true } });
    expect(askedFor(team.subject)).toStrictEqual([SET_BODY]);
    expect(await tokensOf(team)).toMatchObject([{ spent: true }]);
    expect(await setWith(token)).toStrictEqual(INVALID);
    expect(askedFor(team.subject)).toHaveLength(1);
  });

  it("sets a client's first password with its mailed link", async () => {
    const client = await clientAccepted();
    const token = await mailed(client);
    expect(await setWith(token)).toStrictEqual({ status: 200, body: { passwordSet: true } });
    expect(askedFor(client.subject)).toHaveLength(1);
  });

  it('refuses the link of a login ended since it was mailed, spending nothing and asking nothing', async () => {
    const team = await teamAccepted();
    const token = await mailed(team);
    expect(codeOf(await as(c.admin, 'access.end', { holderId: team.personId }))).toBe('applied');
    expect(await setWith(token)).toStrictEqual(INVALID);
    expect(askedFor(team.subject)).toStrictEqual([]);
    expect(await tokensOf(team)).toMatchObject([{ spent: false }]);

    const client = await clientAccepted();
    const clientToken = await mailed(client);
    expect(codeOf(await as(c.admin, 'client_login.revoke', { clientId: client.clientId }))).toBe(
      'applied',
    );
    expect(await setWith(clientToken)).toStrictEqual(INVALID);
    expect(askedFor(client.subject)).toStrictEqual([]);
  });

  it('refuses a link past its 72 hours', async () => {
    const team = await teamAccepted();
    const token = await mailed(team);
    await w.db.admin.execute(
      `update password_reset_tokens
          set created_at = now() - interval '73 hours', expires_at = now() - interval '1 hour'
        where login_id = $1`,
      [team.login],
    );
    expect(await setWith(token)).toStrictEqual(INVALID);
    expect(askedFor(team.subject)).toStrictEqual([]);
  });

  it('keeps a reset token to 30 minutes, and binds a token to its own login', async () => {
    const team = await teamAccepted();
    await mailed(team);
    const other = await teamAccepted();
    await expect(
      w.db.admin.execute(
        `insert into password_reset_tokens (business_id, id, login_id, token_hash, expires_at)
         values ($1, $2, $3, repeat('b', 64), now() + interval '31 minutes')`,
        [w.alpha, randomUUID(), team.login],
      ),
    ).rejects.toThrow(/password_reset_tokens_short_life/u);
    // Spent first, so only the binding can refuse the second row.
    await w.db.admin.execute(
      'update password_reset_tokens set spent_at = now() where login_id = $1',
      [team.login],
    );
    await expect(
      w.db.admin.execute(
        `insert into password_reset_tokens
           (business_id, id, login_id, token_hash, expires_at, link_id)
         select t.business_id, $2, $3, repeat('c', 64), now() + interval '1 hour', t.link_id
           from password_reset_tokens t where t.login_id = $1 and t.link_id is not null`,
        [team.login, randomUUID(), other.login],
      ),
    ).rejects.toThrow(/password_reset_tokens_link_fkey/u);
  });
});
