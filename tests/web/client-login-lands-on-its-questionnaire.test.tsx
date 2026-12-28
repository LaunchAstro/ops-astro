// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
// @database-suite conformance isolation: a client login lands on its own questionnaire in the client's frame, and a teammate lands as before, over the real API (#2724)
/* eslint-disable max-lines-per-function -- each case walks one sign-in in order */
//
// A client's login signs in with an email and a password and lands on its own
// brand voice questionnaire, answering it, in the client's chrome: the
// client's name and Sign out, and no rail, tab row, face switch, search,
// timer or dock. A teammate signs in and lands on the board as before. Sign
// out from the client's chrome ends the session as the person menu's does.
// The application over the real API (`client-login-lands-world.tsx`); every
// name and address is made up.

import { afterEach, describe, expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import { memberIn, useSignInWorld } from '../api/sign-in-world.ts';
import { browser, person, until } from './sign-in-page-world.tsx';
import {
  clientOf,
  openApp,
  operationsSince,
  seatedAt,
  signedInAs,
  type Opened,
} from './client-login-lands-world.tsx';

useSignInWorld('clientlands');

let opened: Opened | null = null;
afterEach(async () => {
  await opened?.view.unmount();
  opened = null;
  window.sessionStorage.clear();
});

describe.skipIf(serverUrl === undefined)('a client login lands on its questionnaire', () => {
  it('signs in with an email and a password and lands on its own questionnaire, answering it', async () => {
    const cal = person();
    const at = await seatedAt('alpha', await clientOf('alpha', 'Harbour Physio'), cal);
    const using = browser([cal]);
    opened = await openApp(using);
    await signedInAs(opened, cal);

    expect(opened.here()).toBe(`/portal/${at.clientId}/brand-voice/`);
    expect(opened.sessions.session?.portal).toStrictEqual({
      client: { id: at.clientId, name: at.name },
    });
    const page = opened;
    await until(
      () => page.view.find('[data-screen="brand-voice"][data-voice-mode="answer"]') !== null,
      'the questionnaire is drawn for answering',
    );
    expect(page.view.find('[data-voice-statement]')).not.toBeNull();
    expect(page.view.find('[data-outcome="denied"]')).toBeNull();
  });

  it("draws the client's chrome: its name and Sign out, and no rail, tabs, face switch, search, timer or dock", async () => {
    const cal = person();
    const at = await seatedAt('alpha', await clientOf('alpha', 'Lantern Dental'), cal);
    opened = await openApp(browser([cal]));
    await signedInAs(opened, cal);
    const page = opened;
    await until(() => page.view.find('[data-screen="brand-voice"]') !== null, 'the page draws');

    const strip = page.view.find('[data-client-frame] .appbar');
    expect((strip as HTMLElement | null)?.dataset['face']).toBe('client');
    expect(strip?.textContent).toContain(at.name);
    const home = page.view.find('[data-client-frame] a[data-client-home]');
    expect(home?.getAttribute('href')).toBe(`/portal/${at.clientId}/brand-voice/`);
    const out = page.view
      .all('[data-client-frame] button')
      .find((button) => button.textContent?.trim() === 'Sign out');
    expect(out).toBeDefined();

    expect(page.view.find('nav.rail')).toBeNull();
    expect(page.view.find('[role="tablist"], .tabrow')).toBeNull();
    expect(page.view.find('.faceswitch, [data-face-switch]')).toBeNull();
    expect(page.view.find('.appbar__search, [data-search]')).toBeNull();
    expect(page.view.find('.appbar__timer')).toBeNull();
    expect(page.view.find('.dock')).toBeNull();
    expect(page.view.text()).not.toContain('Viewing as the client');
    expect(page.view.text()).not.toContain('Agency view');
  });

  it('signs out from the client chrome: the session ends and the sign-in page shows', async () => {
    const cal = person();
    await seatedAt('alpha', await clientOf('alpha', 'Copper Kettle'), cal);
    const using = browser([cal]);
    opened = await openApp(using);
    await signedInAs(opened, cal);
    const page = opened;
    await until(() => page.view.find('[data-screen="brand-voice"]') !== null, 'the page draws');

    const out = page.view
      .all('[data-client-frame] button')
      .find((button) => button.textContent?.trim() === 'Sign out') as HTMLButtonElement;
    out.click();
    await until(() => page.sessions.session === null, 'the session ends');
    await until(() => page.view.find('form.signin__form') !== null, 'sign-in shows');
    expect(page.here()).toBe('/sign-in');
  });

  it('a teammate signs in and lands on the board as before, in the agency frame', async () => {
    const tia = person();
    await memberIn('alpha', tia.subject);
    const using = browser([tia]);
    opened = await openApp(using);
    const before = using.sent.length;
    await signedInAs(opened, tia);

    expect(opened.here()).toBe('/tasks/');
    expect(opened.sessions.session?.portal).toBeNull();
    expect(JSON.parse(window.sessionStorage.getItem('ops-astro.session') ?? '{}')).toHaveProperty(
      'portal',
      null,
    );
    expect(opened.view.find('[data-client-frame]')).toBeNull();
    expect(opened.view.find('nav.rail')).not.toBeNull();
    // The sign-in's reads in the business: the person, then the portal, which answers none.
    expect(operationsSince(using, before).slice(0, 2)).toStrictEqual([
      'session.person',
      'session.portal',
    ]);
  });
});
