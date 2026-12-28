// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
// @database-suite conformance isolation: a client login revoked while its page is open ends at its next request and draws the ended state (#2724)
/* eslint-disable max-lines-per-function -- each case keeps its page and its revoke in one place */
//
// A teammate ends a client's login while its questionnaire is open. The next
// request the page makes, an answer's save or the questionnaire read again,
// is refused for the ended access, the session ends in the tab, and the
// sign-in page says the session ended with the server's code; the save was
// refused, not kept. A client whose standing goes with no access ending (its
// two keys revoked one by one) is answered as a login with no standing, and
// that too ends the session, even in a tab reloaded since, whose first read is
// the refused one, as its business was the server's from sign-in.
// Over the real API; every name and address is made up.

import { afterEach, describe, expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import { useSignInWorld, world } from '../api/sign-in-world.ts';
import { browser, person, until } from './sign-in-page-world.tsx';
import { FIRST_SECTION, YES_NO, card } from './brand-voice-screen-world.tsx';
import {
  clientOf,
  landed,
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
    await landed(page, 'its first reads answer');

    expect(await revoked(at)).toBe('applied');
    await page.go('/portal/');
    await page.go(`/portal/${at.clientId}/brand-voice/`);
    await until(() => page.sessions.session === null, 'the session ends');
    await until(() => page.view.find('[data-reason="session-ended"]') !== null, 'ended state');
    expect(page.view.find('[data-code="AUTH_ACCESS_ENDED"]')?.textContent).toContain(
      'Your access has ended',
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
    await landed(page, 'its first reads answer');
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
    expect(page.view.find('[data-code="AUTH_ACCESS_ENDED"]')?.textContent).toContain(
      'Your access has ended',
    );
    expect(
      using.answered.some(
        (one) => one.path.endsWith('/questionnaire/answer') && one.status === 403,
      ),
    ).toBe(true);
  });

  it('ends the session when its keys are revoked with no access ending, at its next read after a reload', async () => {
    const cal = person();
    const at = await seatedAt('alpha', await clientOf('alpha', 'Copper Kettle'), cal);
    const using = browser([cal]);
    opened = await openApp(using);
    await signedInAs(opened, cal);
    const first = opened;
    await until(() => first.view.find('[data-voice-mode="answer"]') !== null, 'it is open');
    await landed(first, 'its first reads answer');

    await world.db.app.withBusiness(at.business, async (tx) => {
      await tx.query(
        `update public.grants set revoked_at = greatest(now(), granted_at)
          where revoked_at is null and collection = 'questionnaire'
            and ((subject_kind = 'person' and subject_id = $1)
              or (subject_kind = 'actor'
                  and subject_id in (select id from actors where person_id = $1)))`,
        [at.personId],
      );
    });
    // Reloaded, the tab's client has heard nothing yet: its first read is the one refused.
    await first.view.unmount();
    opened = await openApp(using, `/portal/${at.clientId}/brand-voice/`);
    const page = opened;
    await until(() => page.sessions.session === null, 'the session ends');
    await until(() => page.view.find('[data-reason="session-ended"]') !== null, 'ended state');
    expect(page.view.find('[data-reason="session-ended"]')?.textContent).toContain(
      'AUTH_NO_MEMBERSHIP',
    );
    expect(page.view.find('[data-client-frame]')).toBeNull();
  });
});
