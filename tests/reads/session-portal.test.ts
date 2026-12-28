// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite conformance isolation: the caller's own face, from one snapshot: a teammate none, a client's login its one client, an outsider or a revoked login refused, a revoke inside either snapshot answered at one instant and ended at the next read (#2724)
/* eslint-disable max-lines-per-function -- each case keeps its people and its read in one place */
//
// `session.portal`: where a signed-in session's face is, read at the real
// door (`executeRead`) as a client login, a teammate and outside people. A
// teammate and a person whose only standing is some other share have no
// portal. A client login lands on its one client, named by id and name and
// nothing else, and an archived client still lands. A login reaching two
// clients' questionnaires is a client face with nowhere to land; a person
// holding any business-wide grant without a membership is refused at the
// door, as before. A revoked login is refused before anything is served.
//
// The portal read and the questionnaire read are each served from one
// snapshot: paused inside the server after the snapshot began, a revoke
// committed on another connection, then let go, each answers what was true at
// that instant (the login's own client), never a teammate's face, and the
// next read is refused for the ended access. Every name is made up.

import { describe, expect, it, vi } from 'vitest';
import { freshSubject, grantTo, type Member } from '../commands/fixture.ts';
import { insertActor, insertLogin, insertMapping, insertPerson } from '../identity/fixture.ts';
import {
  as,
  c,
  codeOf,
  enrol,
  invitedLogin,
  newClient,
  noDatabase,
  placed,
  readAs,
  signedIn,
  useClientLoginWorld,
  w,
  type Placed,
} from '../access/c39-c-world.ts';
import { act, twoConnections, within } from '../access/c39-c-race-world.ts';

// One pause inside the server, after a snapshot read's standing and before its answer.
const gate = vi.hoisted(() => {
  const state: { pause: (() => Promise<void>) | null } = { pause: null };
  return {
    state,
    /** Wrap a read row's `serve` so it waits on the next pause armed. */
    paused<Row extends { serve: (...args: never[]) => Promise<unknown> }>(row: Row): Row {
      return {
        ...row,
        serve: async (...args: never[]) => {
          const pause = state.pause;
          state.pause = null;
          await pause?.();
          return await row.serve(...args);
        },
      };
    },
  };
});

vi.mock('../../packages/core-commands/src/reads/session-portal.ts', async (original) => {
  const real =
    await original<typeof import('../../packages/core-commands/src/reads/session-portal.ts')>();
  const row = real.SESSION_PORTAL_READS['session.portal'];
  return { ...real, SESSION_PORTAL_READS: { 'session.portal': gate.paused(row as never) } };
});
vi.mock('../../packages/core-commands/src/reads/questionnaire-read.ts', async (original) => {
  const real =
    await original<typeof import('../../packages/core-commands/src/reads/questionnaire-read.ts')>();
  const row = real.QUESTIONNAIRE_READS['questionnaire.get'];
  return { ...real, QUESTIONNAIRE_READS: { 'questionnaire.get': gate.paused(row as never) } };
});

const nothing = (): void => {};

/** Arm one pause: `reached` once the next snapshot read is inside it, `release` to go on. */
function armPause(): { readonly reached: Promise<void>; readonly release: () => void } {
  let reach = nothing;
  let release = nothing;
  const reached = new Promise<void>((resolve) => {
    reach = resolve;
  });
  const go = new Promise<void>((resolve) => {
    release = resolve;
  });
  gate.state.pause = async () => {
    reach();
    await go;
  };
  return { reached, release };
}

useClientLoginWorld();

/**
 * The client's login revoked by its admin on a connection of its own, as a teammate in
 * another tab: the paused read holds its own connection, and the revoke never waits for it.
 */
async function revokedApart(at: Placed): Promise<string> {
  return await twoConnections(async (own) =>
    codeOf(
      await within(
        act(own, at.business, c.admin, 'client_login.revoke', { clientId: at.clientId }),
        'the revoke',
      ),
    ),
  );
}

/** A client with an accepted login, and that login as the envelope sees it. */
async function clientLogin(business: string = w.alpha): Promise<{
  readonly at: Placed;
  readonly login: Member;
  readonly name: string;
}> {
  const at = await placed(business);
  const { invitationId, token } = await invitedLogin(at);
  expect((await enrol(token)).status).toBe(200);
  const [row] = await w.db.admin.execute<{ name: string }>(
    'select name from clients where id = $1',
    [at.clientId],
  );
  return { at, login: await signedIn(invitationId, at.business), name: String(row?.name) };
}

/** The read's answer, or its refusal's code. */
async function portalRead(who: Member, business: string): Promise<unknown> {
  const answer = await readAs(who, business, 'session.portal');
  return codeOf(answer) === 'applied' ? answer : codeOf(answer);
}

/** A person of alpha with a login and no membership, whose one grant is `grant`. */
async function outsider(
  grant: (
    tx: Parameters<Parameters<typeof w.db.app.withBusiness>[1]>[0],
    who: Member,
  ) => Promise<unknown>,
): Promise<Member> {
  const subject = `outsider-${crypto.randomUUID()}`;
  return await w.db.app.withBusiness(w.alpha, async (tx) => {
    const personId = await insertPerson(tx, 'Olive Outside');
    const actorId = await insertActor(tx, personId);
    await insertMapping(tx, await insertLogin(tx, subject), personId, c.admin.actorId as string);
    const who: Member = { personId, actorId, presented: freshSubject(subject) };
    await grant(tx, who);
    return who;
  });
}

describe.skipIf(noDatabase)('session.portal', () => {
  it('a teammate has no portal', async () => {
    expect(await portalRead(c.admin, w.alpha)).toStrictEqual({ ok: true, portal: null });
    expect(await portalRead(c.member, w.alpha)).toStrictEqual({ ok: true, portal: null });
  });

  it('a client login lands on its one client, named by its id and name and nothing more', async () => {
    const { at, login, name } = await clientLogin();
    expect(await portalRead(login, at.business)).toStrictEqual({
      ok: true,
      portal: { client: { id: at.clientId, name } },
    });
  });

  it("another business's client login lands on its own client in its own business", async () => {
    const { at, login, name } = await clientLogin(w.bravo);
    expect(await portalRead(login, w.bravo)).toStrictEqual({
      ok: true,
      portal: { client: { id: at.clientId, name } },
    });
    expect(await portalRead(login, w.alpha)).not.toMatchObject({ ok: true });
  });

  it('an archived client still lands: its questionnaire reads and does not change', async () => {
    const { at, login, name } = await clientLogin();
    await w.db.app.withBusiness(w.alpha, async (tx) => {
      await grantTo(tx, c.admin, 'manage', undefined, false, 'record');
    });
    expect(codeOf(await as(c.admin, 'client.archive', { clientId: at.clientId }))).toBe('applied');
    expect(await portalRead(login, at.business)).toStrictEqual({
      ok: true,
      portal: { client: { id: at.clientId, name } },
    });
  });

  it('a person whose only standing is another share has no portal', async () => {
    const elsewhere = await newClient();
    const shared = await outsider(
      async (tx, who) =>
        await grantTo(tx, who, 'read', { kind: 'party', id: elsewhere }, false, 'client'),
    );
    expect(await portalRead(shared, w.alpha)).toStrictEqual({ ok: true, portal: null });
  });

  it("a login reaching two clients' questionnaires is a client face with nowhere to land", async () => {
    const { at, login } = await clientLogin();
    const second = await newClient();
    await w.db.app.withBusiness(w.alpha, async (tx) => {
      await grantTo(tx, login, 'read', { kind: 'party', id: second }, false, 'questionnaire');
    });
    expect(await portalRead(login, at.business)).toStrictEqual({
      ok: true,
      portal: { client: null },
    });
  });

  it('a person holding a business-wide grant with no membership is refused at the door', async () => {
    const everywhere = await outsider(
      async (tx, who) => await grantTo(tx, who, 'read', undefined, false, 'questionnaire'),
    );
    expect(await portalRead(everywhere, w.alpha)).toBe('AUTH_NO_MEMBERSHIP');
  });

  it('a revoked client login is refused before anything is served', async () => {
    const { at, login } = await clientLogin();
    expect(codeOf(await as(c.admin, 'client_login.revoke', { clientId: at.clientId }))).toBe(
      'applied',
    );
    expect(await portalRead(login, at.business)).toBe('AUTH_ACCESS_ENDED');
  });

  it("a revoke committed inside the portal read's snapshot answers the login's own client, then ends it", async () => {
    const { at, login, name } = await clientLogin();
    const pause = armPause();
    const reading = within(portalRead(login, at.business), 'the paused portal read');
    await within(pause.reached, 'the pause');
    expect(await revokedApart(at)).toBe('applied');
    pause.release();
    expect(await reading).toStrictEqual({
      ok: true,
      portal: { client: { id: at.clientId, name } },
    });
    expect(await portalRead(login, at.business)).toBe('AUTH_ACCESS_ENDED');
  });

  it("a revoke committed inside the questionnaire read's snapshot answers that instant's questionnaire, then ends it", async () => {
    const { at, login } = await clientLogin();
    const pause = armPause();
    const reading = within(
      readAs(login, at.business, 'questionnaire.get', { clientId: at.clientId }),
      'the paused questionnaire read',
    );
    await within(pause.reached, 'the pause');
    expect(await revokedApart(at)).toBe('applied');
    pause.release();
    const answer = (await reading) as unknown as { questionnaire?: { clientId?: string } };
    expect(answer.questionnaire?.clientId).toBe(at.clientId);
    expect(
      codeOf(await readAs(login, at.business, 'questionnaire.get', { clientId: at.clientId })),
    ).toBe('AUTH_ACCESS_ENDED');
  });
});
