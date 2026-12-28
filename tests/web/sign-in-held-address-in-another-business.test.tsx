// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
// @database-suite conformance isolation: a held address in another business is offered back only once that business's probe admits the new session (#2719, #1999 proof 28, a retained guard)
//
// #1999 proof 28 (#2719), a retained guard: a held address in another
// business opens the board, and the switch back is offered only once the
// capabilities probe in that business admits the new session. Over the real
// API: a person signs in and lands in alpha with an address held in bravo; the
// probe names no business, and names bravo only after a login there is
// planted (after the sign-in, since a login in two businesses cannot sign in).
// That the same task key in two businesses is never replayed under the other
// is App's, proved over its stand-in in `session-end-task-work`.

import { afterEach, describe, expect, it } from 'vitest';
import { heldAddressOffer } from '../../apps/web/src/held-address.tsx';
import { serverUrl } from '../acceptance/world.ts';
import { memberIn, useSignInWorld, world } from '../api/sign-in-world.ts';
import { grantTo } from '../commands/fixture.ts';
import { browser, openPage, person, signInAs, until, type Page } from './sign-in-page-world.tsx';

useSignInWorld('signinpage28');

let page: Page | undefined;
afterEach(async () => {
  await page?.view.unmount();
  page = undefined;
});

const HELD = { businessKey: 'bravo', address: '/task/TSK-1', code: 'AUTH_SESSION_EXPIRED' };

describe.skipIf(serverUrl === undefined)('a held address in another business', () => {
  it('28. the switch to the held business is offered only after its probe admits the new session', async () => {
    const gil = person();
    await memberIn('alpha', gil.subject);
    const using = browser([gil]);
    page = await openPage(using, HELD);
    await signInAs(page, gil);
    await until(() => page?.landed.length === 1, 'the person lands');
    const next = page.landed[0];
    if (next === undefined) throw new Error('nothing landed');
    expect(next.businessKey).toBe('alpha');
    const offer = async () =>
      await heldAddressOffer({ held: HELD, next, apiOrigin: '', fetch: using.fetch });

    expect(await offer()).toEqual({ kind: 'unnamed' });
    // A login in bravo planted after the sign-in, its person holding a live grant there.
    const planted = await memberIn('bravo', gil.subject);
    await world.db.app.withBusiness(world.bravo, async (tx) => {
      await grantTo(tx, { personId: planted.personId, actorId: planted.actorId } as never, 'read');
    });
    expect(await offer()).toEqual({ kind: 'switch', businessKey: 'bravo', address: '/task/TSK-1' });
  });
});
