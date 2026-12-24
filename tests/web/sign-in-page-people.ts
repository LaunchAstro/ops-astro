// SPDX-License-Identifier: AGPL-3.0-only
//
// The people the sign-in page's proofs sign in (#1999 PR 3), made-up data on
// the test database: a member whose login has an authenticator app, and a
// client login, an external person with no membership and no role key whose
// only standing in one business is a share on one of its clients (#2712).

import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import { personPath } from '../acceptance/world.ts';
import {
  answerWith,
  api,
  endingsBackdated,
  memberIn,
  tokenFor,
  UPGRADING,
  world,
} from '../api/sign-in-world.ts';
import { addClient } from '../commands/fixture.ts';
import { insertActor, insertLogin, insertMapping, insertPerson } from '../identity/fixture.ts';
import { settle } from '../surfaces/mount.tsx';
import type { Page, Person } from './sign-in-page-world.tsx';
import { asOwner } from '../support/as-owner.ts';

/** How the one share reads: a live read share unless a case says otherwise. */
export interface Share {
  readonly action?: string;
  /** Seconds from now the share lapses; negative for one already lapsed. */
  readonly lapsesIn?: number;
  readonly revoked?: boolean;
}

/** A client login of `key` under `subject`: one share on one client, and nothing else there. */
export async function clientIn(
  key: 'alpha' | 'bravo',
  subject: string,
  share: Share = {},
): Promise<{ readonly personId: string; readonly grantId: string }> {
  const businessId = key === 'alpha' ? world.alpha : world.bravo;
  const owner = key === 'alpha' ? world.ada : world.bea;
  const clientId = randomUUID();
  await addClient(world.db.app, businessId, clientId, owner as never);
  const grantId = randomUUID();
  const personId = await world.db.app.withBusiness(businessId, async (tx) => {
    const made = await insertPerson(tx, 'client-contact');
    await insertActor(tx, made);
    await insertMapping(tx, await insertLogin(tx, subject), made, owner.actorId as string);
    await asOwner(
      tx,
      `insert into public.grants (business_id, id, subject_kind, subject_id, scope_kind, scope_id,
                                  collection, action, granted_by_actor_id, granted_at, expires_at)
       values ($1, $2, 'person', $3, 'party', $4, 'client', $5, $6,
               clock_timestamp() - interval '1 hour',
               case when $7::int is null then null
                    else clock_timestamp() + make_interval(secs => $7::int) end)`,
      [
        tx.businessId,
        grantId,
        made,
        clientId,
        share.action ?? 'read',
        owner.actorId,
        share.lapsesIn ?? null,
      ],
    );
    if (share.revoked === true) {
      await tx.query(
        'update public.grants set revoked_at = clock_timestamp() where business_id = $1 and id = $2',
        [tx.businessId, grantId],
      );
    }
    return made;
  });
  return { personId, grantId };
}

/** A member of `key` whose login has a verified authenticator factor, made through the real routes. */
export async function factorMemberIn(key: 'alpha' | 'bravo', who: Person): Promise<string> {
  const { personId } = await memberIn(key, who.subject);
  await factorFor(key, who);
  return personId;
}

/** A verified authenticator factor for `who`'s login in `key`, made through the real routes. */
export async function factorFor(key: 'alpha' | 'bravo', who: Person): Promise<void> {
  const token = await tokenFor(who.subject);
  for (const [name, body] of [
    ['enrol', {}],
    ['verify', { code: '123456' }],
  ] as const) {
    // eslint-disable-next-line no-await-in-loop -- enrol, then verify
    const response = await api.fetch(
      new Request(`http://api.test${personPath(key, `/account/factor/${name}`)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
      }),
    );
    expect(response.status, `factor ${name}`).toBe(200);
  }
  await endingsBackdated(who.subject);
  // The page's code goes through the factor route, whose provider upgrades the presented token.
  answerWith({ 'POST /factors/factor-one/verify': UPGRADING });
}

/** Type the six digits and press Continue. */
export async function giveTheCode(page: Page, code = '123456'): Promise<void> {
  await page.view.type('input[data-step-up="code"]', code);
  await page.view.click('form.signin__form button[type="submit"]');
  await settle();
}

/** What a person could read or pick on the page: every control's id, name and type. */
export function controls(page: Page): readonly string[] {
  return [
    ...page.view.host.querySelectorAll(
      'input, select, textarea, [role="listbox"], [role="combobox"]',
    ),
  ].map(
    (one) =>
      `${one.tagName.toLowerCase()}#${one.id}[${one.getAttribute('name') ?? ''}](${one.getAttribute('type') ?? ''})`,
  );
}

/** The page names no business: no business control, label or hint, and no key, name or id in it. */
export function namesNoBusiness(page: Page, businesses: readonly string[]): void {
  const html = page.view.host.innerHTML;
  expect(html, 'a business field, label or hint').not.toMatch(/business/iu);
  for (const one of businesses) expect(html, `the page names ${one}`).not.toContain(one);
}
