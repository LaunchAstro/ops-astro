// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// Settings ▸ Access's grant grid when the list is read again while a choice
// or a review is open, through the real App and client against the stand-in
// API of `access-screen-world.tsx`. A finished invitation resend is what
// reads the list again here, as it does on the real screen.
//
// What these prove: a review never gives to a client the latest read no
// longer lists; a confirmed review that is still sending skips a step a newer
// read shows held; a level chosen for one place is dropped when the picked
// places change so that it would take something away; choosing a level
// replaces that permission's Details ticks; an area counts a row with a
// pending Details tick as giving access; a confirmed review still sending
// stops once the latest read is refused; and after an outage it goes by the
// read that recovers.

import { afterEach, describe, expect, it } from 'vitest';
import { settle } from './mount.tsx';
import {
  ACME,
  ADA,
  BOLT,
  MANAGE_AND_SHARE,
  MIA,
  access,
  heldAnswer,
  json,
  open,
  refusal,
  server,
  unmountAll,
} from './access-screen-world.tsx';
import {
  chooseLevel,
  openGrant,
  pickClient,
  reviewAndGive,
  tickLevel,
} from './access-grant-world.tsx';
import type { Mounted } from './mount.tsx';

afterEach(unmountAll);

const WHOLE = { kind: 'business', id: null };
const taskGrant = (action: string, scope: unknown = WHOLE) => ({
  grantId: `g-${action}`,
  collection: 'task',
  action,
  scope,
});
const PENDING = {
  invitationId: 'i-pending',
  name: 'Invited',
  address: 'invited@example.test',
  role: 'member',
  state: 'pending',
  createdAt: '2026-09-28T01:00:00.000Z',
  sentAt: '2026-09-28T01:00:05.000Z',
  expiresAt: '2026-10-05T01:00:00.000Z',
};

async function flush(): Promise<void> {
  for (let turn = 0; turn < 8; turn += 1) {
    // eslint-disable-next-line no-await-in-loop -- each answer settles before the next is looked at
    await settle();
  }
}

const reads = (api: ReturnType<typeof server>) =>
  api.calls.filter((call) => call.url.endsWith('/access/read'));
const grantsSent = (api: ReturnType<typeof server>) =>
  api.commands().filter((call) => call.url.endsWith('/access/grant'));

/** A screen whose invitation resend is held, to read the list again on cue. */
async function withResend(
  api: ReturnType<typeof server>,
  hold?: (url: string) => Promise<Response> | null,
): Promise<{ view: Mounted; reread: () => Promise<void> }> {
  const resent = heldAnswer();
  const fetch = ((url: string | URL, init?: RequestInit) => {
    if (String(url).endsWith('/invitation/resend')) return resent.promise;
    return hold?.(String(url)) ?? api.fetch(url, init);
  }) as typeof globalThis.fetch;
  const view = await open(fetch);
  await view.click('[data-invitation-acts="i-pending"] [data-act="resend"] button');
  const reread = async (): Promise<void> => {
    resent.resolve(json({ recordId: 'i-pending', revision: 2 }));
    await flush();
  };
  return { view, reread };
}

describe('Settings ▸ Access grant grid when the list is read again', () => {
  it('never gives to a client the latest read no longer lists', async () => {
    const gone = { ...access([ADA, MIA]), clientRecords: [BOLT] };
    const api = server([json(access([ADA, MIA])), json(gone)], undefined, MANAGE_AND_SHARE, [
      PENDING,
    ]);
    const { view, reread } = await withResend(api);
    await openGrant(view, MIA.personId);
    await pickClient(view, ACME.clientId);
    await tickLevel(view, 'tasks', 'task:read');
    await view.click('[data-access="grant"] [data-act="review"] button');
    await reread();
    expect(reads(api)).toHaveLength(2);
    if (view.find('[data-confirm="grant"]') !== null) await reviewAndGive(view);
    expect(grantsSent(api)).toEqual([]);
  });

  it('skips a step a newer read shows held while the review is still sending', async () => {
    const first = heldAnswer();
    const holding = { ...MIA, grants: [taskGrant('comment')] };
    const api = server(
      [json(access([ADA, MIA])), json(access([ADA, holding]))],
      undefined,
      MANAGE_AND_SHARE,
      [PENDING],
    );
    let grants = 0;
    const { view, reread } = await withResend(api, (url) => {
      if (!url.endsWith('/access/grant')) return null;
      grants += 1;
      return grants === 1 ? first.promise : null;
    });
    await openGrant(view, MIA.personId);
    await chooseLevel(view, 'tasks', 'task', 'view');
    await reviewAndGive(view);
    await reread();
    first.resolve(json({ recordId: 'g-read', revision: 1 }));
    await flush();
    expect(grants, 'only Read went: Comment was held by then').toBe(1);
  });
});

describe('Settings ▸ Access grant grid choices against the places picked', () => {
  it('drops a chosen level when a newly picked client holds something outside it', async () => {
    const holding = { ...MIA, grants: [taskGrant('write', { kind: 'party', id: ACME.clientId })] };
    const view = await open(server([json(access([ADA, holding]))]).fetch);
    await openGrant(view, MIA.personId);
    await chooseLevel(view, 'tasks', 'task', 'view');
    await pickClient(view, ACME.clientId);
    expect(view.find('[data-level-pick="task view"] button')?.getAttribute('aria-checked')).toBe(
      'false',
    );
  });

  it("replaces the permission's Details ticks when a level is chosen", async () => {
    const api = server([json(access([ADA, MIA]))]);
    const view = await open(api.fetch);
    await openGrant(view, MIA.personId);
    await tickLevel(view, 'tasks', 'task:write');
    await chooseLevel(view, 'tasks', 'task', 'view');
    await reviewAndGive(view);
    expect(grantsSent(api).map((call) => call.body['action'])).toEqual(['read', 'comment']);
  });

  it('counts a row with a pending Details tick as giving access', async () => {
    const view = await open(server([json(access([ADA, MIA]))]).fetch);
    await openGrant(view, MIA.personId);
    await tickLevel(view, 'tasks', 'task:read');
    expect(view.find('[data-area="tasks"] [data-area-count]')?.textContent).toBe('1/4');
  });
});

/** A screen whose review's first grant answer is held, counting the grants sent. */
async function heldFirstGrant(api: ReturnType<typeof server>) {
  const first = heldAnswer();
  let grants = 0;
  const { view, reread } = await withResend(api, (url) => {
    if (!url.endsWith('/access/grant')) return null;
    grants += 1;
    return grants === 1 ? first.promise : null;
  });
  const release = async (): Promise<void> => {
    first.resolve(json({ recordId: 'g-read', revision: 1 }));
    await flush();
  };
  return { view, reread, release, sent: () => grants };
}

describe('Settings ▸ Access grant grid when the latest read fails', () => {
  it('sends nothing more once the latest read is refused', async () => {
    const api = server(
      [json(access([ADA, MIA])), refusal('SCOPE_NOT_GRANTED', 403)],
      undefined,
      MANAGE_AND_SHARE,
      [PENDING],
    );
    const { view, reread, release, sent } = await heldFirstGrant(api);
    await openGrant(view, MIA.personId);
    await chooseLevel(view, 'tasks', 'task', 'view');
    await reviewAndGive(view);
    await reread();
    expect(view.find('[data-outcome="denied"]')).not.toBeNull();
    await release();
    expect(sent(), 'only Read went: the refused read lists nothing to give').toBe(1);
  });

  it('goes by the read that recovers after an outage', async () => {
    const holding = { ...MIA, grants: [taskGrant('comment')] };
    const api = server(
      [json(access([ADA, MIA])), new Response(null, { status: 503 }), json(access([ADA, holding]))],
      undefined,
      MANAGE_AND_SHARE,
      [PENDING],
    );
    const { view, reread, release, sent } = await heldFirstGrant(api);
    await openGrant(view, MIA.personId);
    await chooseLevel(view, 'tasks', 'task', 'view');
    await reviewAndGive(view);
    await reread();
    await view.click('[data-outcome="unavailable"] button');
    await flush();
    expect(reads(api)).toHaveLength(3);
    await release();
    expect(sent(), 'only Read went: the recovered read shows Comment held').toBe(1);
  });
});
