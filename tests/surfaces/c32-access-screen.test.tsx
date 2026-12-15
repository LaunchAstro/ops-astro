// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// C32 and C58 on Settings ▸ Access, through the real App and client against a
// stand-in API that answers the bodies `access.read` and the three access
// commands return (`tests/reads/effective-permissions.test.ts` pins them on
// the real server).
//
// The screen draws Team, Clients and Agents from one read, each with what it
// may do now; gives a person one permission, over the whole business or one
// client; ends a person's access in one confirmed act; and revokes an agent's
// delegation by its own id. What reaches another business or another client
// is the server's to refuse (`C32 isolation`, `C58 isolation`); what this
// screen owes is to ask only its own business, to name a client only from the
// read's own records, and to draw a refusal as a refusal, never as an empty list.

import { afterEach, describe, expect, it } from 'vitest';
import { settle } from './mount.tsx';
import {
  ACME,
  ADA,
  BOLT,
  CLEO,
  MIA,
  MIA_ON_ACME,
  access,
  heldAnswer,
  json,
  open,
  openAgent,
  openPerson,
  pageOf,
  pageText,
  pressRevokeDelegation,
  refusal,
  rowOf,
  server,
  unmountAll,
} from './access-screen-world.tsx';
import { openGrant, pickClient, reviewAndGive, tickLevel } from './access-grant-world.tsx';

afterEach(unmountAll);

describe('C32 Settings ▸ Access', () => {
  it('C32 access screen: team, client logins and agents from one person list, each with its preview', async () => {
    const api = server([json(access([ADA, MIA]))]);
    const view = await open(api.fetch);
    expect(view.find('[data-screen="access"]')).not.toBeNull();
    expect(rowOf(view, ADA.personId)).toContain('Ada Alpha');
    expect(rowOf(view, MIA.personId)).toContain('Mia Alpha');
    expect(rowOf(view, CLEO.personId)).toContain('Client login');
    expect(view.find('[data-access="members"]')?.textContent).toContain('Draft the weekly report');
    // Each person's page says what the grant check would allow, over what.
    expect(await pageOf(view, ADA.personId)).toContain('Access: Custom');
    expect(pageText(view)).toContain('Give and end');
    expect(pageText(view)).toContain('Whole business');
    await view.click('[data-act="members"] button');
    expect(await pageOf(view, CLEO.personId)).toContain('Tasks: Custom');
    expect(pageText(view)).toContain(ACME.name);
    await view.click('[data-act="members"] button');
    expect(await pageOf(view, MIA.personId)).toContain('Nothing yet');
    // One read, of its own business only.
    expect(api.calls.map((call) => call.url)).toEqual(['/api/b/alpha/access/read']);
  });

  it('C32 owner check: give a teammate one client, and their page shows that client only', async () => {
    const api = server([json(access([ADA, MIA])), json(access([ADA, MIA_ON_ACME]))]);
    const view = await open(api.fetch);
    await openGrant(view, MIA.personId);
    await pickClient(view, ACME.clientId);
    await tickLevel(view, 'tasks', 'task:read');
    await reviewAndGive(view);
    expect(api.commands()).toEqual([
      {
        url: '/api/b/alpha/access/grant',
        body: expect.objectContaining({
          holderId: MIA.personId,
          collection: 'task',
          action: 'read',
          clientId: ACME.clientId,
        }) as unknown,
      },
    ]);
    // What she may do is the server's, reread after the grant.
    await view.click('[data-access="grant"] [data-act="cancel"] button');
    const page = pageText(view);
    expect(page).toContain(ACME.name);
    expect(page).not.toContain(BOLT.name);
    expect(page).not.toContain('Whole business');
  });
});

describe('C32 give access holders on Settings ▸ Access', () => {
  it('C32 give access: a client holds no membership to grant on, so has no grant screen', async () => {
    // access.grant refuses anyone without an active membership (NOT_FOUND), and
    // a client stands on shares only, so a grant to one could only ever be refused.
    const view = await open(server([json(access([ADA, MIA]))]).fetch);
    await openPerson(view, CLEO.personId);
    expect(view.find('[data-access="person"]')).not.toBeNull();
    expect(view.find('[data-access="person"] [data-act="give"]')).toBeNull();
    await view.click('[data-act="members"] button');
    await openPerson(view, MIA.personId);
    expect(view.find('[data-access="person"] [data-act="give"]')).not.toBeNull();
  });
});

describe('Settings ▸ Access money step-up', () => {
  it('says a money permission is usable only after a second factor in the last hour', async () => {
    const whole = { kind: 'business', id: null };
    const payer = {
      ...MIA,
      permissions: [
        { collection: 'billing', action: 'decide', scope: whole, stepUp: true },
        { collection: 'task', action: 'read', scope: whole, stepUp: false },
      ],
    };
    const view = await open(server([json(access([ADA, payer]))]).fetch);
    const page = await pageOf(view, MIA.personId);
    expect(page).toContain('Billing: Custom, needs a second factor in the last hour');
    expect(page.match(/in the last hour/gu)).toHaveLength(1);
  });
});

describe('C32 grants and revocations on Settings ▸ Access', () => {
  it('C32 whole business: a grant with no client sends a null client', async () => {
    const api = server([json(access([ADA, MIA]))]);
    const view = await open(api.fetch);
    await openGrant(view, MIA.personId);
    await tickLevel(view, 'tasks', 'task:comment');
    await reviewAndGive(view);
    expect(api.commands()[0]?.body).toEqual(
      expect.objectContaining({
        holderId: MIA.personId,
        collection: 'task',
        action: 'comment',
        clientId: null,
      }),
    );
  });

  it('C32 refusal shown: a refused grant keeps the server code, and what she may do is not changed', async () => {
    // A second read would answer Mia on Acme, so a reread after the refusal
    // would show on her page as well as in the calls.
    const api = server([json(access([ADA, MIA])), json(access([ADA, MIA_ON_ACME]))], () =>
      refusal('SCOPE_NOT_GRANTED', 403),
    );
    const view = await open(api.fetch);
    await openGrant(view, MIA.personId);
    await pickClient(view, ACME.clientId);
    await tickLevel(view, 'tasks', 'task:read');
    await reviewAndGive(view);
    expect(view.find('[data-access-outcome]')?.textContent).toContain('SCOPE_NOT_GRANTED');
    // The one read the screen opened on, the refused grant, and no read after it.
    expect(api.calls.map((call) => call.url)).toEqual([
      '/api/b/alpha/access/read',
      '/api/b/alpha/access/grant',
    ]);
    await view.click('[data-access="grant"] [data-act="cancel"] button');
    expect(pageText(view)).toContain('Nothing yet');
    expect(pageText(view)).not.toContain(ACME.name);
  });
});

describe('C32 isolation on the Access screen', () => {
  it('C32 isolation (screen): a denied read is drawn denied, never as an empty list', async () => {
    const api = server([refusal('SCOPE_NOT_GRANTED', 403)]);
    const view = await open(api.fetch);
    expect(view.find('[data-outcome="denied"]')).not.toBeNull();
    expect(view.host.innerHTML).toContain('data-refusal="SCOPE_NOT_GRANTED"');
    expect(view.find('[data-access="members"]')).toBeNull();
    expect(view.find('[data-access="give"]')).toBeNull();
  });

  it('C32 isolation (screen): a scope naming no client of this read is never given a name', async () => {
    const stray = {
      ...MIA,
      permissions: [
        { collection: 'task', action: 'read', scope: { kind: 'party', id: 'c-elsewhere' } },
      ],
    };
    const api = server([json(access([ADA, stray]))]);
    const view = await open(api.fetch);
    expect(rowOf(view, MIA.personId)).toContain('a client not listed here');
    expect(await pageOf(view, MIA.personId)).toMatch(/a client not listed here/iu);
    expect(view.find('[data-screen="access"]')?.textContent).not.toContain('c-elsewhere');
  });
});

const CONFIRM_REVOKE = '[data-confirm="revoke-delegation"] [data-act="revoke"] button';

describe('C32 agents on Settings ▸ Access', () => {
  it('C32 agents: a live delegation is revoked by its own id once confirmed, then the list is reread', async () => {
    const api = server([json(access([ADA, MIA])), json(access([ADA, MIA], []))]);
    const view = await open(api.fetch);
    await openAgent(view, 'd-1');
    expect(pageText(view)).toContain('Tasks: Custom');
    expect(
      view.find('[data-access="agent"] [data-custom-details] [data-actions]')?.textContent,
      'the agent may edit the task, and nothing more',
    ).toBe('Edit');
    await view.click('[data-revoke="d-1"] button');
    await view.click(CONFIRM_REVOKE);
    await settle();
    await settle();
    expect(api.commands()).toEqual([
      {
        url: '/api/b/alpha/delegation/revoke',
        body: expect.objectContaining({ delegationId: 'd-1' }) as unknown,
      },
    ]);
    expect(view.find('[data-agent="d-1"]')).toBeNull();
  });

  it('C32 agents: a second act while one is out is not sent, and the page says so', async () => {
    const held = heldAnswer();
    const api = server([json(access([ADA, MIA]))], () => held.promise);
    const view = await open(api.fetch);
    for (let press = 0; press < 2; press += 1) {
      // eslint-disable-next-line no-await-in-loop -- one confirmed press after another, as a person makes them
      await pressRevokeDelegation(view, 'd-1');
      // eslint-disable-next-line no-await-in-loop -- as above
      await view.click(CONFIRM_REVOKE);
    }
    const outcome = view.find('[data-access-outcome]');
    expect(outcome?.getAttribute('role')).toBe('alert');
    expect(outcome?.textContent).toContain('Not sent');
    held.resolve(json({ recordId: 'd-1', revision: 2 }));
    await settle();
    await settle();
    expect(api.commands().map((call) => call.url)).toEqual(['/api/b/alpha/delegation/revoke']);
  });
});
