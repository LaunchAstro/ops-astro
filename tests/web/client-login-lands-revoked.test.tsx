// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
/* eslint-disable max-lines-per-function -- each case keeps its page and its revoke in one place */
//
// A teammate ends a client's login while its questionnaire is open. The next
// request the page makes, an answer's save or the questionnaire read again,
// is refused for the ended access, the session ends in the tab, and the
// sign-in page says the session ended with the server's code; the save was
// refused, not kept. Over the real API; every name and address is made up.

import { afterEach, describe, expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import { useSignInWorld } from '../api/sign-in-world.ts';
import { browser, person, until } from './sign-in-page-world.tsx';
import { FIRST_SECTION, YES_NO, card } from './brand-voice-screen-world.tsx';
import {
  clientOf,
  openApp,
  revoked,
  seatedAt,
  signedInAs,
  type Opened,
} from './client-login-lands-world.tsx';

useSignInWorld('clientrevoked');

let opened: Opened | null = null;
afterEach(async () => {
  await opened?.view.unmount();
  opened = null;
  window.sessionStorage.clear();
});

describe.skipIf(serverUrl === undefined)("a client's login revoked while its page is open", () => {
  it('ends the session when the questionnaire is read again and draws the ended state', async () => {
    const cal = person();
    const at = await seatedAt('alpha', await clientOf('alpha', 'Lantern Dental'), cal);
    const using = browser([cal]);
    opened = await openApp(using);
    await signedInAs(opened, cal);
    const page = opened;
    await until(() => page.view.find('[data-voice-mode="answer"]') !== null, 'it is open');

    expect(await revoked(at)).toBe('applied');
    await page.go('/portal/');
    await page.go(`/portal/${at.clientId}/brand-voice/`);
    await until(() => page.sessions.session === null, 'the session ends');
    await until(() => page.view.find('[data-reason="session-ended"]') !== null, 'ended state');
    expect(page.view.find('[data-reason="session-ended"]')?.textContent).toContain(
      'AUTH_ACCESS_ENDED',
    );
    expect(page.view.find('[data-voice-statement]')).toBeNull();
  });

  it('ends the session when an answer is saved and draws the ended state', async () => {
    const cal = person();
    const at = await seatedAt('alpha', await clientOf('alpha', 'Harbour Physio'), cal);
    const using = browser([cal]);
    opened = await openApp(using);
    await signedInAs(opened, cal);
    const page = opened;
    await until(
      () => page.view.find('[data-voice-mode="answer"]') !== null,
      'the questionnaire is open for answering',
    );
    await page.view.click(`[data-voice-section="${FIRST_SECTION}"] [data-voice-open] button`);
    await until(() => page.view.find(card(YES_NO)) !== null, 'the section is open');

    expect(await revoked(at)).toBe('applied');

    const yes = page.view
      .all(`${card(YES_NO)} [role="group"] button`)
      .find((button) => button.textContent === 'Yes') as HTMLButtonElement;
    yes.click();
    await until(() => page.sessions.session === null, 'the session ends');
    await until(
      () => page.view.find('[data-reason="session-ended"]') !== null,
      'the ended state shows',
    );
    expect(page.view.find('[data-reason="session-ended"]')?.textContent).toContain(
      'AUTH_ACCESS_ENDED',
    );
    expect(
      using.answered.some(
        (one) => one.path.endsWith('/questionnaire/answer') && one.status === 403,
      ),
    ).toBe(true);
  });
});
