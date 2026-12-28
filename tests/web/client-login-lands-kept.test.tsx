// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
// @database-suite conformance isolation: a client's face kept across a reload, and a session kept before the mark dropped with nothing read (#2724)
/* eslint-disable max-lines-per-function -- each case keeps its tab and its reload in one place */
//
// A client's signed-in tab across a reload. The face the sign-in landed in is
// kept with the session: reloaded at the root, the tab opens its own
// questionnaire in the client's frame, never the dashboard. A session kept
// without that mark predates it and is not trusted as a teammate's: it is
// dropped at load, the sign-in page shows, and nothing is read in any business.
// A storage that refuses writes keeps the face in memory; the reload then has
// nothing kept and asks for a sign-in. Over the real API; every name and
// address is made up.

import { afterEach, describe, expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import { useSignInWorld } from '../api/sign-in-world.ts';
import { browser, person, until } from './sign-in-page-world.tsx';
import {
  aMoment,
  clientOf,
  openApp,
  operationsSince,
  seatedAt,
  signedInAs,
  type Opened,
} from './client-login-lands-world.tsx';

useSignInWorld('clientkept');

const KEPT = 'ops-astro.session';

let opened: Opened | null = null;
afterEach(async () => {
  await opened?.view.unmount();
  opened = null;
  window.sessionStorage.clear();
});

const refuse = (): never => {
  throw new Error('the storage refuses');
};

/** A tab storage that holds nothing: every write refused, as a full or blocked one is. */
function refusing(): Storage {
  return {
    length: 0,
    clear: () => {},
    getItem: () => null,
    key: () => null,
    removeItem: () => {},
    setItem: refuse,
  };
}

describe.skipIf(serverUrl === undefined)("a client's tab reloaded", () => {
  it("keeps the client's face: reloaded at the root it opens its own questionnaire", async () => {
    const cal = person();
    const at = await seatedAt('alpha', await clientOf('alpha', 'Harbour Physio'), cal);
    const using = browser([cal]);
    opened = await openApp(using);
    await signedInAs(opened, cal);
    expect(JSON.parse(window.sessionStorage.getItem(KEPT) ?? '{}')).toMatchObject({
      portal: { client: { id: at.clientId, name: at.name } },
    });
    await opened.view.unmount();

    opened = await openApp(using, '/');
    const page = opened;
    await until(() => page.view.find('[data-screen="brand-voice"]') !== null, 'it reopens');
    expect(page.here()).toBe(`/portal/${at.clientId}/brand-voice/`);
    expect(page.view.find('[data-client-frame]')).not.toBeNull();
    expect(page.view.find('nav.rail')).toBeNull();
  });

  it('drops a session kept before the mark: the sign-in page shows and nothing is read', async () => {
    const cal = person();
    const at = await seatedAt('alpha', await clientOf('alpha', 'Lantern Dental'), cal);
    const using = browser([cal]);
    opened = await openApp(using);
    await signedInAs(opened, cal);
    const kept = JSON.parse(window.sessionStorage.getItem(KEPT) ?? '{}') as Record<string, unknown>;
    await opened.view.unmount();
    opened = null;
    const { portal: _mark, ...before } = kept;

    for (const address of ['/', '/tasks/', `/portal/${at.clientId}/brand-voice/`]) {
      window.sessionStorage.setItem(KEPT, JSON.stringify(before));
      const from = using.sent.length;
      // oxlint-disable-next-line no-await-in-loop -- one tab at a time
      const page = await openApp(using, address);
      // oxlint-disable-next-line no-await-in-loop -- as above
      await aMoment();
      expect(page.sessions.session, address).toBeNull();
      expect(window.sessionStorage.getItem(KEPT), address).toBeNull();
      expect(page.view.find('form.signin__form'), address).not.toBeNull();
      expect(page.view.find('[data-client-frame]'), address).toBeNull();
      expect(page.view.find('nav.rail'), address).toBeNull();
      expect(operationsSince(using, from), address).toStrictEqual([]);
      // oxlint-disable-next-line no-await-in-loop -- as above
      await page.view.unmount();
    }
  });

  it('a storage that refuses keeps the face in memory, and the reload asks for a sign-in', async () => {
    const cal = person();
    const at = await seatedAt('alpha', await clientOf('alpha', 'Copper Kettle'), cal);
    const using = browser([cal]);
    const storage = refusing();
    opened = await openApp(using, '/sign-in', storage);
    await signedInAs(opened, cal);
    expect(opened.sessions.session?.portal).toStrictEqual({
      client: { id: at.clientId, name: at.name },
    });
    expect(opened.here()).toBe(`/portal/${at.clientId}/brand-voice/`);
    await opened.view.unmount();

    opened = await openApp(using, `/portal/${at.clientId}/brand-voice/`, storage);
    await aMoment();
    expect(opened.sessions.session).toBeNull();
    expect(opened.view.find('[data-client-frame]')).toBeNull();
  });
});
