// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// Resend on a team invitation whose answer was lost sends no second email
// (#4097): each `invitation.resend` the server takes is one email, so the next
// press repeats the first act by its operation id, whatever came between. The
// API is `access-screen-world.tsx`'s stand-in; every name is made up.

import { afterEach, expect, it } from 'vitest';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { AccessScreen } from '../../apps/web/src/screens/Access.tsx';
import {
  ADA,
  MANAGE_AND_SHARE,
  MIA,
  access,
  json,
  live,
  openPerson,
  refusal,
  server,
  unmountAll,
} from './access-screen-world.tsx';
import { mount, settle, type Mounted } from './mount.tsx';

afterEach(unmountAll);

const SENT = '2026-09-28T01:00:05.000Z';
const invitation = (id: string, over: Readonly<Record<string, unknown>> = {}) => ({
  invitationId: id,
  name: `Name ${id}`,
  address: `${id}@example.test`,
  role: 'member',
  state: 'pending',
  createdAt: '2026-09-28T01:00:00.000Z',
  sentAt: SENT,
  expiresAt: '2026-10-05T01:00:00.000Z',
  ...over,
});

type Answer = 'lost' | 'stored' | (() => Response);

/** The screen over two invitations; each act gets the next answer, then `stored`. */
async function screen(answers: Answer[], listed = [invitation('i-a'), invitation('i-b')]) {
  const api = server(
    [json(access([ADA, MIA]))],
    () => {
      const next = answers.shift() ?? 'stored';
      if (next === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
      return next === 'stored' ? json({ recordId: 'i', revision: 2 }) : next();
    },
    MANAGE_AND_SHARE,
    listed,
  );
  const client = new OperationsClient({
    origin: '',
    businessKey: 'alpha',
    signedIn: true,
    fetch: api.fetch,
  });
  const view = await mount(<AccessScreen client={client} grantKey="alpha:ada" />);
  live.push(view);
  await settle();
  await settle();
  const ids = () => api.commands().map((call) => call.body['operationId']);
  return { view, ids, listed };
}

async function act(view: Mounted, id: string, name: 'resend' | 'revoke' = 'resend') {
  await view.click(`[data-invitation-acts="${id}"] [data-act="${name}"] button`);
  await settle();
  await settle();
}

it.each([
  'QUOTA_EXCEEDED',
  'AUTH_UNKNOWN_LOGIN',
  'AUTH_NO_MEMBERSHIP',
  'AUTH_ACCESS_ENDED',
  'ACTOR_INACTIVE',
  'AUTH_SESSION_EXPIRED',
  'AUTH_SESSION_IDLE',
  'AUTH_SECOND_FACTOR_REQUIRED',
  'AUTH_CROSS_SITE',
  'AUTH_SESSION_MISMATCH',
  'STEP_UP_REQUIRED',
])('lost, then %s, then pressed again: the same act', async (code) => {
  const { view, ids } = await screen(['lost', () => refusal(code, 409)]);
  await act(view, 'i-a');
  await act(view, 'i-a');
  expect(view.find('[data-access-outcome="refused"]')?.textContent).toContain(code);
  await act(view, 'i-a');
  expect(ids()).toHaveLength(3);
  expect(new Set(ids()).size).toBe(1);
});

it.each([
  ['stored', 'stored' as const],
  ['refused as no longer pending', () => refusal('TRANSITION_NOT_PERMITTED', 409)],
  ['refused by the hourly limit on emails', () => refusal('RATE_LIMITED', 429)],
])('once %s, the next press is a new act', async (_, answer) => {
  const { view, ids } = await screen([answer]);
  await act(view, 'i-a');
  await act(view, 'i-a');
  expect(ids()).toHaveLength(2);
  expect(ids()[1]).not.toBe(ids()[0]);
});

it('a lost Resend stays the same act though another invitation is resent between', async () => {
  const { view, ids } = await screen(['lost']);
  await act(view, 'i-a');
  await act(view, 'i-b');
  await act(view, 'i-a');
  expect(ids()[1]).not.toBe(ids()[0]);
  expect(ids()[2]).toBe(ids()[0]);
});

it('a lost Resend stays the same act though a Revoke of it is refused between', async () => {
  const { view, ids } = await screen(['lost', () => refusal('SCOPE_NOT_GRANTED', 403)]);
  await act(view, 'i-a');
  await act(view, 'i-a', 'revoke');
  await act(view, 'i-a');
  expect(ids()[1]).not.toBe(ids()[0]);
  expect(ids()[2]).toBe(ids()[0]);
});

it('a lost Resend whose own email already shows as sent is still the same act', async () => {
  const { view, ids, listed } = await screen(['lost']);
  // The mail unit was quicker than the read behind the lost answer.
  listed[0] = invitation('i-a', { sentAt: '2026-09-28T02:30:00.000Z' });
  await act(view, 'i-a');
  expect(view.find('[data-invitation="i-a"]')?.closest('tr')?.textContent).toContain('02:30');
  await act(view, 'i-a');
  expect(ids()[1]).toBe(ids()[0]);
});

it('a lost Resend stays the same act after a look at a person’s page', async () => {
  const { view, ids } = await screen(['lost']);
  await act(view, 'i-a');
  await openPerson(view, MIA.personId);
  expect(view.find('[data-access="invitations"]')).toBeNull();
  await view.click('[data-access="person"] button');
  await settle();
  await act(view, 'i-a');
  expect(ids()).toHaveLength(2);
  expect(ids()[1]).toBe(ids()[0]);
});

it('Send password link, lost and pressed again, is the same act', async () => {
  const { view, ids } = await screen(
    ['lost'],
    [invitation('i-a', { state: 'accepted', canRenewPassword: true })],
  );
  await act(view, 'i-a');
  await act(view, 'i-a');
  expect(ids()).toHaveLength(2);
  expect(ids()[1]).toBe(ids()[0]);
});

it('Send password link is a new act after a Resend lost while the invitation was pending', async () => {
  const { view, ids, listed } = await screen(['lost']);
  listed[0] = invitation('i-a', { state: 'accepted', canRenewPassword: true });
  await act(view, 'i-a');
  expect(view.find('[data-invitation-acts="i-a"]')?.textContent).toBe('Send password link');
  await act(view, 'i-a');
  expect(ids()).toHaveLength(2);
  expect(ids()[1]).not.toBe(ids()[0]);
});
