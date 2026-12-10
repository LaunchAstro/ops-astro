// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
/* eslint-disable max-lines-per-function -- each case keeps its hold and its departure in one place */
//
// A client's sign-in left while its portal read is out: Cancel, unmount or
// `pagehide`, with the read's answer held on the way back. When the answer is
// let go it lands nowhere: no session is kept, no address under the portal is
// drawn, nothing more is read in the business than the sign-in's own two
// reads, and the attempt's provider session is ended. Over the real API; every name and address is made up.

import { afterEach, describe, expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import { ended, useSignInWorld } from '../api/sign-in-world.ts';
import { browser, depart, DEPARTURES, person, signInAs, until } from './sign-in-page-world.tsx';
import { aMoment, clientOf, openApp, seatedAt, type Opened } from './client-login-lands-world.tsx';

useSignInWorld('clientdepartures');

const KEPT = 'ops-astro.session';

let opened: Opened | null = null;
afterEach(async () => {
  await opened?.view.unmount();
  opened = null;
  window.sessionStorage.clear();
});

describe.skipIf(serverUrl === undefined)(
  "a client's sign-in left while its portal read is out",
  () => {
    it.each(DEPARTURES)(
      '%s: the held answer lands nowhere and the attempt is ended',
      async (how) => {
        const cal = person();
        await seatedAt('alpha', await clientOf('alpha', 'Harbour Physio'), cal);
        const using = browser([cal]);
        const held = using.hold((path) => path.endsWith('/session/portal'), 'answer');
        const page = await openApp(using);
        opened = page;
        await signInAs({ view: page.view, landed: [] }, cal);
        await held.reached;
        const inBusiness = (from: number): string[] =>
          using.sent
            .slice(from)
            .map((one) => one.path)
            .filter((path) => path.startsWith('/api/b/'));
        expect(inBusiness(0).map((path) => path.split('/').slice(-2).join('/'))).toStrictEqual([
          'session/person',
          'session/portal',
        ]);
        const before = using.sent.length;

        await depart({ view: page.view, landed: [] }, how);
        if (how === 'unmount') opened = null;
        held.release();
        await aMoment(150);

        expect(page.sessions.session).toBeNull();
        expect(window.sessionStorage.getItem(KEPT)).toBeNull();
        expect(page.seen.some((address) => address.startsWith('/portal/'))).toBe(false);
        expect(inBusiness(before)).toStrictEqual([]);
        if (how !== 'unmount') expect(page.view.find('[data-client-frame]')).toBeNull();
        const attempt = using.grants[0]?.sessionId ?? '';
        await until(async () => await ended(attempt), 'the provider session is ended');
      },
    );
  },
);
