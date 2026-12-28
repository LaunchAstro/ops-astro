// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: C39-C revoke against provisioning: an ended client login's owed provision is cancelled, never made, and a late make reopens its ending
/* eslint-disable max-lines-per-function -- each schedule keeps its steps in one place */
//
// A client's login ended before the provider made it is never made after
// (C39-C revoke against provisioning). The endings loop settles endings
// before provisions, and a provider with no such user answers an ending's
// ban as done; so an owed provision of an ended login is cancelled and never
// claimed, a make that lands after the ending reopens that ending, and a
// cancelled row that had been tried (its answer lost) reopens it too, so the
// next pass bans the user the late make left.

import { describe, expect, it } from 'vitest';
import {
  settleLoginProvisions,
  type LoginProvider,
  type ProviderAnswer,
} from '../../packages/core-commands/src/index.ts';
import {
  as,
  c,
  codeOf,
  enrol,
  invitedLogin,
  noDatabase,
  placed,
  useClientLoginWorld,
  w,
} from './c39-c-world.ts';
import { one } from './enrolment-accept-world.ts';

useClientLoginWorld();

const unused = async (): Promise<ProviderAnswer<void>> =>
  await Promise.resolve({ ok: false, fault: 'unreachable' });

/** A promise held until its release is called. */
function gate(): { readonly landed: Promise<void>; readonly release: () => void } {
  const held: { release?: () => void } = {};
  const landed = new Promise<void>((resolve) => {
    held.release = resolve;
  });
  return { landed, release: () => held.release?.() };
}

/** A provider whose make answers `made` once `release` is called, and what it was asked. */
function slowMaker() {
  const asked: string[] = [];
  const { landed, release } = gate();
  const provider: LoginProvider = {
    endSessions: unused,
    deactivate: unused,
    createUser: async (subject) => {
      asked.push(subject);
      await landed;
      return { ok: true, value: 'made' };
    },
  };
  return { asked, provider, release };
}

/** A client's login accepted; its owed provision's id and its login's id. */
async function acceptedLogin() {
  const at = await placed();
  const { invitationId, token } = await invitedLogin(at);
  expect((await enrol(token)).status).toBe(200);
  const row = await one<{ id: string; login_id: string }>(
    'select id, login_id from login_provisions where invitation_id = $1',
    [invitationId],
  );
  return { at, provision: row.id, login: row.login_id };
}

/** Its ending's provider steps, as the endings loop reads them: owed while either is null. */
const endingOf = async (login: string) =>
  await one<{ owed: boolean }>(
    `select bool_or(sessions_ended_at is null or login_deactivated_at is null) as owed
       from access_endings where login_id = $1`,
    [login],
  );

/** The ending's steps stamped done, as a ban answered "no such user" leaves them. */
const settledAsGone = async (login: string): Promise<void> => {
  await w.db.admin.execute(
    `update access_endings set sessions_ended_at = now(), login_deactivated_at = now()
      where login_id = '${login}'`,
  );
};

describe.skipIf(noDatabase)("a client's login ended before the provider made it", () => {
  it('revoked before its first provisioning pass: the row is cancelled and the provider is never asked', async () => {
    const { at, provision, login } = await acceptedLogin();
    expect(codeOf(await as(c.admin, 'client_login.revoke', { clientId: at.clientId }))).toBe(
      'applied',
    );
    await settledAsGone(login);
    const { asked, provider } = slowMaker();
    await settleLoginProvisions(w.db.app, w.alpha, provider, { only: [provision] });
    expect(asked).toStrictEqual([]);
    expect(
      await one('select state from login_provisions where id = $1', [provision]),
    ).toStrictEqual({ state: 'cancelled' });
    expect(await endingOf(login)).toStrictEqual({ owed: false });
  });

  it('revoked while a claimed make is in flight: the make lands after the ending settled, and the ending is owed again', async () => {
    const { at, provision, login } = await acceptedLogin();
    const { asked, provider, release } = slowMaker();
    const settling = settleLoginProvisions(w.db.app, w.alpha, provider, { only: [provision] });
    await expect.poll(() => asked.length).toBe(1);
    expect(codeOf(await as(c.admin, 'client_login.revoke', { clientId: at.clientId }))).toBe(
      'applied',
    );
    await settledAsGone(login);
    release();
    await settling;
    expect(await endingOf(login)).toStrictEqual({ owed: true });
  });

  it('a tried row whose answer was lost is cancelled once its claim lapses, and the ending is owed again', async () => {
    const { at, provision, login } = await acceptedLogin();
    const lost: LoginProvider = {
      endSessions: unused,
      deactivate: unused,
      createUser: async () => await Promise.resolve({ ok: false, fault: 'slow' }),
    };
    await settleLoginProvisions(w.db.app, w.alpha, lost, { only: [provision] });
    expect(codeOf(await as(c.admin, 'client_login.revoke', { clientId: at.clientId }))).toBe(
      'applied',
    );
    await settledAsGone(login);
    const { asked, provider } = slowMaker();
    await settleLoginProvisions(w.db.app, w.alpha, provider, {
      only: [provision],
      claimSeconds: 0,
    });
    expect(asked).toStrictEqual([]);
    expect(
      await one('select state from login_provisions where id = $1', [provision]),
    ).toStrictEqual({ state: 'cancelled' });
    expect(await endingOf(login)).toStrictEqual({ owed: true });
  });
});
