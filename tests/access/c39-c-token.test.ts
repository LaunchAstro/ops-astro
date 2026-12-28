// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: C39-C token: a client's invitation is bound to its client and address, works once, lasts 7 days, and its token never reaches a stored row, answer, log or audit payload
/* eslint-disable max-lines-per-function -- each case keeps its schedule in one place */
//
// A client contact's invitation link: bound to that client and the contact's
// address, good for seven days, used once, replaced by a newer link, and kept
// nowhere but as its hash. Accepting it on the enrolment route seats the
// contact as a login at that client alone, holding the questionnaire's read
// and write there and nothing else.

import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { linkIn, storedText } from './c39-t-world.ts';
import {
  as,
  c,
  codeOf,
  enrol,
  grantsOf,
  invitedLogin,
  noDatabase,
  placed,
  send,
  useClientLoginWorld,
  w,
} from './c39-c-world.ts';
import { NOTHING, one, seated } from './enrolment-accept-world.ts';

useClientLoginWorld();

const INVALID = { status: 401, body: { code: 'ENROLMENT_LINK_INVALID' } };

/** Everything written to the console while a case runs, as one string. */
const logged: string[] = [];
beforeEach(() => {
  logged.length = 0;
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, level).mockImplementation((...parts: unknown[]) => {
      logged.push(parts.map(String).join(' '));
    });
  }
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe.skipIf(noDatabase)("a client contact's invitation link (C39-C token)", () => {
  it('seats the contact at its own client: the two questionnaire grants, no membership, the login owed', async () => {
    const at = await placed();
    const other = await placed();
    const { invitationId, token } = await invitedLogin(at);
    const pending = await invitedLogin(other);
    const row = await one<{
      client_id: string;
      address: string;
      person_id: string;
      role_key: string;
    }>('select client_id, address, person_id, role_key from invitations where id = $1', [
      invitationId,
    ]);
    expect(row).toStrictEqual({
      client_id: at.clientId,
      address: at.address,
      person_id: at.personId,
      role_key: 'client',
    });
    expect(await enrol(token)).toStrictEqual({
      status: 200,
      body: { accepted: true, for: 'client' },
    });
    expect(await seated(invitationId)).toStrictEqual({
      state: 'accepted',
      spent: 1,
      actors: 1,
      memberships: 0,
      logins: 1,
      grants: 2,
      owed: 1,
    });
    expect(await grantsOf(at.personId)).toStrictEqual([
      `questionnaire:read@party:${at.clientId}`,
      `questionnaire:write@party:${at.clientId}`,
    ]);
    // The other client's invitation is untouched by this link.
    expect(await seated(pending.invitationId)).toMatchObject({ state: 'pending', ...NOTHING });
  });

  it('works once: a second accept of the same link is the dead-link answer and writes nothing more', async () => {
    const at = await placed();
    const { invitationId, token } = await invitedLogin(at);
    expect((await enrol(token)).status).toBe(200);
    const after = await seated(invitationId);
    expect(await enrol(token)).toStrictEqual(INVALID);
    expect(await seated(invitationId)).toStrictEqual(after);
    expect(await grantsOf(at.personId)).toHaveLength(2);
  });

  it('lasts seven days, and a lapsed link is the dead-link answer', async () => {
    const at = await placed();
    const { invitationId, token } = await invitedLogin(at);
    const life = await one<{ days: number }>(
      `select round(extract(epoch from (expires_at - created_at)) / 86400)::int as days
         from invitations where id = $1`,
      [invitationId],
    );
    expect(life.days).toBe(7);
    await w.db.admin.execute(
      `update enrolment_tokens set expires_at = clock_timestamp() - interval '1 second'
        where invitation_id = $1`,
      [invitationId],
    );
    expect(await enrol(token)).toStrictEqual(INVALID);
    expect(await seated(invitationId)).toMatchObject({ state: 'pending', ...NOTHING });
  });

  it("is dead once its invitation's own lifetime has passed, whatever the link's", async () => {
    const at = await placed();
    const { invitationId, token } = await invitedLogin(at);
    await w.db.admin.execute(
      `update invitations set expires_at = clock_timestamp() - interval '1 second' where id = $1`,
      [invitationId],
    );
    expect(await enrol(token)).toStrictEqual(INVALID);
    expect(await seated(invitationId)).toMatchObject({ ...NOTHING });
  });

  it('cannot be moved to another client, address or person once written', async () => {
    const at = await placed();
    const other = await placed();
    const { invitationId, token } = await invitedLogin(at);
    for (const [column, value] of [
      ['client_id', other.clientId],
      ['address', other.address],
      ['person_id', other.personId],
    ] as const) {
      // eslint-disable-next-line no-await-in-loop -- one column at a time
      await expect(
        w.db.admin.execute(`update invitations set ${column} = $2 where id = $1`, [
          invitationId,
          value,
        ]),
        column,
      ).rejects.toThrow();
    }
    expect((await enrol(token)).status).toBe(200);
    expect(await grantsOf(at.personId)).toHaveLength(2);
    expect(await grantsOf(other.personId)).toStrictEqual([]);
  });

  it('is replaced by a resend: the older link is dead, the newer one seats', async () => {
    const at = await placed();
    const { invitationId, token: older } = await invitedLogin(at);
    expect(codeOf(await as(c.admin, 'client_login.resend', { clientId: at.clientId }))).toBe(
      'applied',
    );
    expect(await send(invitationId)).toMatchObject({ ok: true });
    const newer = linkIn(w.provider.outbox.at(-1)?.body).token;
    expect(newer).not.toBe(older);
    expect(await enrol(older)).toStrictEqual(INVALID);
    expect((await enrol(newer)).status).toBe(200);
  });

  it('answers an unknown or malformed link alike', async () => {
    expect(await enrol(randomBytes(32).toString('base64url'))).toStrictEqual(INVALID);
    expect(await enrol('not-a-token')).toStrictEqual(INVALID);
  });

  it('keeps the token out of every stored row, audit payload, answer and log line', async () => {
    const at = await placed();
    const { invitationId, token } = await invitedLogin(at);
    const answered = await enrol(token);
    const again = await enrol(token);
    const provisions = await w.db.admin.execute<{ t: string }>(
      "select coalesce(string_agg(to_jsonb(p)::text, ' '), '') as t from public.login_provisions p",
    );
    const grants = await w.db.admin.execute<{ t: string }>(
      "select coalesce(string_agg(to_jsonb(g)::text, ' '), '') as t from public.grants g",
    );
    const audit = await w.db.admin.execute<{ t: string }>(
      `select coalesce(string_agg(to_jsonb(a)::text, ' '), '') as t from public.audit_events a
        where subject_record_id = $1`,
      [invitationId],
    );
    const everything = [
      await storedText(),
      provisions[0]?.t,
      grants[0]?.t,
      audit[0]?.t,
      JSON.stringify(answered),
      JSON.stringify(again),
      logged.join('\n'),
    ].join(' ');
    expect(everything).not.toContain(token);
  });
});
