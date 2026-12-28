// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
// @database-suite conformance isolation: the landing raced: a revoke or a grant change against the page load and each sign-in step held (#2724)
/* eslint-disable max-lines-per-function -- each case keeps its schedule in one place */
//
// The landing's races, each forced by holding one request of the browser
// while a teammate acts on the database through another connection:
// - a revoke against the page's load: the questionnaire's read held before it
//   reaches the server, the revoke committed, then let go: the read is refused
//   for the ended access and the ended state draws, with no answer shown;
// - a revoke during sign-in: the sign-in's portal read held before the server,
//   the revoke committed, then let go: nothing lands, the one sign-in message
//   shows and the attempt's provider session is ended;
// - a revoke after the portal answered: its answer held on the way back, the
//   revoke committed, then let go: the answer was true when the server gave
//   it, so the login lands on its page, and the page's first read is refused
//   and draws the ended state;
// - a grant change during sign-in: the portal read held before the server
//   while the login is given a second client's questionnaire: it lands in the
//   client's frame at the no-client address, every address refused, no read
//   sent; given after the portal answered, it lands on its first client, as
//   the face is the sign-in's;
// - a revoke while the business step is held: refused as any ended login is.
// Over the real API; every name and address is made up.

import { afterEach, describe, expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import { ended, useSignInWorld, world } from '../api/sign-in-world.ts';
import { grantTo, type Member } from '../commands/fixture.ts';
import { browser, person, said, until, type Browser } from './sign-in-page-world.tsx';
import {
  aMoment,
  clientOf,
  openApp,
  operationsSince,
  revoked,
  seatedAt,
  type Opened,
} from './client-login-lands-world.tsx';
import { signInAs } from './sign-in-page-world.tsx';

useSignInWorld('clientraces');

let opened: Opened | null = null;
afterEach(async () => {
  await opened?.view.unmount();
  opened = null;
  window.sessionStorage.clear();
});

const portalRead = (path: string): boolean => path.endsWith('/session/portal');

/** Press Sign in and leave the attempt to run. */
async function pressSignIn(page: Opened, who: ReturnType<typeof person>): Promise<void> {
  await signInAs({ view: page.view, landed: [] }, who);
}

/** The attempt's provider session, once the password grant made it. */
const attemptSession = (using: Browser): string => using.grants[0]?.sessionId ?? '';

describe.skipIf(serverUrl === undefined)('the landing raced', () => {
  it('a revoke against the page load: the held read is refused and the ended state draws', async () => {
    const cal = person();
    const at = await seatedAt('alpha', await clientOf('alpha', 'Harbour Physio'), cal);
    const using = browser([cal]);
    const held = using.hold((path) => path.endsWith('/questionnaire/get'), 'request');
    opened = await openApp(using);
    await pressSignIn(opened, cal);
    await held.reached;
    expect(opened.here()).toBe(`/portal/${at.clientId}/brand-voice/`);

    expect(await revoked(at)).toBe('applied');
    held.release();

    const page = opened;
    await until(() => page.sessions.session === null, 'the session ends');
    await until(() => page.view.find('[data-reason="session-ended"]') !== null, 'ended state');
    expect(page.view.find('[data-code="AUTH_ACCESS_ENDED"]')?.textContent).toContain(
      'Your access has ended',
    );
    expect(page.view.find('[data-voice-statement]')).toBeNull();
  });

  it('a revoke during sign-in: nothing lands, the one message shows, the attempt is ended', async () => {
    const cal = person();
    const at = await seatedAt('alpha', await clientOf('alpha', 'Lantern Dental'), cal);
    const using = browser([cal]);
    const held = using.hold(portalRead, 'request');
    opened = await openApp(using);
    await pressSignIn(opened, cal);
    await held.reached;

    expect(await revoked(at)).toBe('applied');
    held.release();

    const page = opened;
    const shown = { view: page.view, landed: [] };
    await until(() => said(shown) !== null, 'the sign-in says why');
    expect(page.sessions.session).toBeNull();
    expect(page.here()).toBe('/sign-in');
    expect(page.view.find('[data-client-frame]')).toBeNull();
    await until(async () => await ended(attemptSession(using)), 'the provider session is ended');
  });

  it('a grant change during sign-in: a second client lands nowhere, every address refused', async () => {
    const cal = person();
    const at = await seatedAt('alpha', await clientOf('alpha', 'Copper Kettle'), cal);
    const second = await clientOf('alpha', 'Saltwater Surf');
    const using = browser([cal]);
    const held = using.hold(portalRead, 'request');
    opened = await openApp(using);
    await pressSignIn(opened, cal);
    await held.reached;

    await world.db.app.withBusiness(world.alpha, async (tx) => {
      const [row] = await tx.query<{ actor: string }>(
        `select id as actor from actors where person_id = $1 and kind = 'person'`,
        [at.personId],
      );
      const login: Member = { personId: at.personId, actorId: String(row?.actor) } as Member;
      await grantTo(tx, login, 'read', { kind: 'party', id: second }, false, 'questionnaire');
    });
    const from = using.sent.length;
    held.release();

    const page = opened;
    await until(() => page.sessions.session !== null, 'it signs in');
    await aMoment();
    expect(page.sessions.session?.portal).toStrictEqual({ client: null });
    expect(page.here()).toBe('/portal/');
    expect(page.view.find('[data-client-frame]')).not.toBeNull();
    expect(page.view.find('[data-outcome="denied"]')).not.toBeNull();
    for (const address of [
      `/portal/${at.clientId}/brand-voice/`,
      `/portal/${second}/brand-voice/`,
      '/tasks/',
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- one address at a time
      await page.go(address);
      // oxlint-disable-next-line no-await-in-loop -- as above
      await aMoment(150);
      expect(page.view.find('[data-outcome="denied"]'), address).not.toBeNull();
    }
    // After the portal read itself, nothing was read.
    expect(operationsSince(using, from).filter((one) => one !== 'session.portal')).toStrictEqual(
      [],
    );
  });

  it("a revoke after the portal answered: it lands, and the page's first read draws the ended state", async () => {
    const cal = person();
    const at = await seatedAt('alpha', await clientOf('alpha', 'Lantern Dental'), cal);
    const using = browser([cal]);
    const held = using.hold(portalRead, 'answer');
    opened = await openApp(using);
    await pressSignIn(opened, cal);
    await held.reached;

    expect(await revoked(at)).toBe('applied');
    held.release();

    const page = opened;
    await until(() => page.view.find('[data-reason="session-ended"]') !== null, 'ended state');
    expect(page.sessions.session).toBeNull();
    expect(page.view.find('[data-code="AUTH_ACCESS_ENDED"]')?.textContent).toContain(
      'Your access has ended',
    );
    expect(page.seen).toContain(`/portal/${at.clientId}/brand-voice/`);
    // The page's first read in the business is refused for the ended access.
    expect(using.answered.some((one) => one.path.startsWith('/api/b/') && one.status === 403)).toBe(
      true,
    );
    expect(page.view.find('[data-voice-statement]')).toBeNull();
  });

  it('a grant change after the portal answered: it lands on its first client', async () => {
    const cal = person();
    const at = await seatedAt('alpha', await clientOf('alpha', 'Copper Kettle'), cal);
    const second = await clientOf('alpha', 'Saltwater Surf');
    const using = browser([cal]);
    const held = using.hold(portalRead, 'answer');
    opened = await openApp(using);
    await pressSignIn(opened, cal);
    await held.reached;

    await world.db.app.withBusiness(world.alpha, async (tx) => {
      const [row] = await tx.query<{ actor: string }>(
        `select id as actor from actors where person_id = $1 and kind = 'person'`,
        [at.personId],
      );
      const login: Member = { personId: at.personId, actorId: String(row?.actor) } as Member;
      await grantTo(tx, login, 'read', { kind: 'party', id: second }, false, 'questionnaire');
    });
    held.release();

    const page = opened;
    await until(() => page.sessions.session !== null, 'it signs in');
    expect(page.sessions.session?.portal).toStrictEqual({
      client: { id: at.clientId, name: at.name },
    });
    expect(page.here()).toBe(`/portal/${at.clientId}/brand-voice/`);
    await page.go(`/portal/${second}/brand-voice/`);
    await aMoment(150);
    expect(page.view.find('[data-outcome="denied"]')).not.toBeNull();
  });

  it('a revoke while the business step is held: refused as any ended login', async () => {
    const cal = person();
    const at = await seatedAt('bravo', await clientOf('bravo', 'Ridgeline Roofing'), cal);
    const using = browser([cal]);
    const held = using.hold((path) => path === '/api/session/business', 'request');
    opened = await openApp(using);
    await pressSignIn(opened, cal);
    await held.reached;

    expect(await revoked(at)).toBe('applied');
    held.release();

    const page = opened;
    const shown = { view: page.view, landed: [] };
    await until(() => said(shown) !== null, 'the sign-in says why');
    expect(page.sessions.session).toBeNull();
    expect(using.sent.some((one) => one.path.startsWith('/api/b/'))).toBe(false);
  });
});
