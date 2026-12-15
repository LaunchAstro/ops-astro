// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// Settings ▸ Access's grant review while it is still sending and the list is
// read again, through the real App and client against the stand-in API of
// `access-screen-world.tsx`. A finished invitation resend is what reads the
// list again here, as it does on the real screen.
//
// What these prove: a refusal of the list, once the read has taken it, stops
// the remaining grants even before the screen draws it; and a grant whose
// answer was lost keeps its operation id when it is sent again after the list
// failed to load and came back.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthorisedRead } from '../../apps/web/src/data/authorised-read.ts';
import { settle } from './mount.tsx';
import {
  ADA,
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
import { chooseLevel, openGrant, reviewAndGive } from './access-grant-world.tsx';

afterEach(unmountAll);
afterEach(() => {
  vi.restoreAllMocks();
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

/** Promise turns only, with no render in between. */
async function microtasks(): Promise<void> {
  for (let turn = 0; turn < 100; turn += 1) {
    // eslint-disable-next-line no-await-in-loop -- each turn lets one more answer through
    await Promise.resolve();
  }
}

interface Sent {
  readonly action: string;
  readonly operationId: string;
}

/** A screen whose invitation resend is held, and whose first grant answer is held, recording every grant sent. */
async function sending(
  api: ReturnType<typeof server>,
  read?: (count: number) => Promise<Response> | null,
) {
  const resent = heldAnswer();
  const first = heldAnswer();
  const sent: Sent[] = [];
  let reads = 0;
  const fetch = ((url: string | URL, init?: RequestInit) => {
    const at = String(url);
    if (at.endsWith('/invitation/resend')) return resent.promise;
    if (at.endsWith('/access/read')) reads += 1;
    const held = at.endsWith('/access/read') ? read?.(reads) : null;
    if (held) return held;
    if (at.endsWith('/access/grant')) {
      sent.push(JSON.parse(String(init?.body)) as Sent);
      if (sent.length === 1) return first.promise;
    }
    return api.fetch(url, init);
  }) as typeof globalThis.fetch;
  const view = await open(fetch);
  await view.click('[data-invitation-acts="i-pending"] [data-act="resend"] button');
  await openGrant(view, MIA.personId);
  await chooseLevel(view, 'tasks', 'task', 'view');
  await reviewAndGive(view);
  const reread = async (): Promise<void> => {
    resent.resolve(json({ recordId: 'i-pending', revision: 2 }));
    await flush();
  };
  return { view, sent, first, reread, reads: () => reads };
}

/** The refusals a read has taken, as it takes them, ahead of any render. */
function refusalsTaken(): string[] {
  const taken: string[] = [];
  const accept = AuthorisedRead.prototype.accept;
  vi.spyOn(AuthorisedRead.prototype, 'accept').mockImplementation(function (
    this: AuthorisedRead<unknown>,
    ...args
  ) {
    const accepted = accept.apply(this, args);
    if (accepted && 'refused' in args[1]) taken.push('refused');
    return accepted;
  });
  return taken;
}

describe('Settings ▸ Access grant review still sending when the list is read again', () => {
  it('stops once the read has taken a refusal, before the screen draws it', async () => {
    const next = heldAnswer();
    const api = server([json(access([ADA, MIA]))], undefined, MANAGE_AND_SHARE, [PENDING]);
    const taken = refusalsTaken();
    const { sent, first, reread, reads } = await sending(api, (count) =>
      count === 2 ? next.promise : null,
    );
    await reread();
    expect(reads()).toBe(2);
    // Outside act's batching, so nothing holds a render back or forces one in.
    const flags = globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean };
    flags.IS_REACT_ACT_ENVIRONMENT = false;
    try {
      next.resolve(refusal('SCOPE_NOT_GRANTED', 403));
      await microtasks();
      expect(taken).toEqual(['refused']);
      first.resolve(json({ recordId: 'g-read', revision: 1 }));
      await microtasks();
    } finally {
      flags.IS_REACT_ACT_ENVIRONMENT = true;
    }
    await flush();
    expect(sent.map((each) => each.action)).toEqual(['read']);
  });

  it('sends a grant whose answer was lost under its operation id again after the list comes back', async () => {
    const api = server(
      [json(access([ADA, MIA])), new Response(null, { status: 503 }), json(access([ADA, MIA]))],
      undefined,
      MANAGE_AND_SHARE,
      [PENDING],
    );
    const { view, sent, first, reread } = await sending(api);
    await reread();
    await view.click('[data-outcome="unavailable"] button');
    await flush();
    first.resolve(new Response(null, { status: 503 }));
    await flush();
    await chooseLevel(view, 'tasks', 'task', 'view');
    await reviewAndGive(view);
    const [initial, again] = sent.filter((each) => each.action === 'read');
    expect(again?.operationId).toBeDefined();
    expect(again?.operationId).toBe(initial?.operationId);
  });
});
