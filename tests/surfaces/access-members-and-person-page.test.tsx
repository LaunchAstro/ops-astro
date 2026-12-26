// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// Settings ▸ Access as a members list and a page per person, through the real
// App and client against the stand-in API of `access-screen-world.tsx`.
//
// What these prove: the list and each page read in plain words, with a
// `collection:action` code only as a small support mark, never the main text;
// every removal, ending and delegation revoke still goes through the command
// it went through before (`access.revoke` by grant id, `access.end` by holder,
// `delegation.revoke` by delegation), only once confirmed, with the same
// refusal handling; and a client is named only from the read's own records.

import { afterEach, describe, expect, it } from 'vitest';
import { settle } from './mount.tsx';
import {
  ACME,
  ADA,
  AGENT,
  BOLT,
  CLEO,
  MANAGE_AND_SHARE,
  MIA,
  RAW_CODE,
  access,
  json,
  mainText,
  open,
  openAgent,
  openPerson,
  pageOf,
  pageText,
  refusal,
  rowOf,
  server,
  unmountAll,
} from './access-screen-world.tsx';

afterEach(unmountAll);

const WHOLE = { kind: 'business', id: null };
const STAFF = ['task:read', 'task:write', 'time:write', 'task:comment', 'person:read', 'docs:read'];
const grantOf = (key: string, scope: unknown, id: string) => {
  const [collection, action] = key.split(':');
  return { grantId: id, collection, action, scope };
};
const permissionOf = (key: string, scope: unknown, stepUp = false) => {
  const [collection, action] = key.split(':');
  return { collection, action, scope, stepUp };
};

/** Mia on the staff set, business-wide. */
const MIA_STAFF = {
  ...MIA,
  permissions: STAFF.map((key) => permissionOf(key, WHOLE)),
  grants: STAFF.map((key, at) => grantOf(key, WHOLE, `g-staff-${String(at)}`)),
};

/** Mia reading tasks on Acme and on Bolt, and commenting on Bolt only. */
const ON = (client: { clientId: string }) => ({ kind: 'party', id: client.clientId });
const MIA_ON_CLIENTS = {
  ...MIA,
  permissions: [permissionOf('task:read', ON(ACME)), permissionOf('task:read', ON(BOLT))],
  grants: [
    grantOf('task:read', ON(ACME), 'g-acme-read'),
    grantOf('task:read', ON(BOLT), 'g-bolt-read'),
    grantOf('docs:read', WHOLE, 'g-docs'),
  ],
};

describe('Settings ▸ Access members list', () => {
  it('lists team members, client logins and agents in one table, in plain words', async () => {
    const view = await open(server([json(access([ADA, MIA]))]).fetch);
    const members = view.find('[data-access="members"]');
    expect(members).not.toBeNull();
    expect(rowOf(view, ADA.personId)).toContain('Team member');
    expect(rowOf(view, ADA.personId)).toContain('Access: Custom');
    expect(rowOf(view, ADA.personId)).toContain('Whole business');
    expect(rowOf(view, MIA.personId)).toContain('No access');
    expect(rowOf(view, CLEO.personId)).toContain('Client login');
    expect(rowOf(view, CLEO.personId)).toContain(ACME.name);
    const agentRow = view.find(`[data-agent="${AGENT.delegationId}"]`)?.closest('tr');
    expect(agentRow?.textContent).toContain('Agent');
    expect(agentRow?.textContent).toContain(AGENT.purpose);
    expect(agentRow?.textContent).toContain(`for ${ADA.name}`);
  });

  it('shows no permission code as the main text of the list', async () => {
    const view = await open(server([json(access([ADA, MIA_STAFF]))]).fetch);
    expect(view.find('[data-access="members"]')).not.toBeNull();
    expect(mainText(view, '[data-access="members"]')).not.toMatch(RAW_CODE);
  });

  it('names the staff set, business-wide, in levels', async () => {
    const view = await open(server([json(access([ADA, MIA_STAFF]))]).fetch);
    expect(rowOf(view, MIA.personId)).toContain('Tasks: Edit');
  });

  it('offers End access on no row of the list', async () => {
    const view = await open(server([json(access([ADA, MIA]))]).fetch);
    expect(view.find(`[data-access="members"] [data-person="${MIA.personId}"]`)).not.toBeNull();
    expect(view.find('[data-access="members"] [data-end]')).toBeNull();
  });
});

describe("Settings ▸ Access a person's page", () => {
  it('shows their policies and what they may do in plain words, the code only small beside them', async () => {
    const view = await open(server([json(access([ADA, MIA_STAFF]))]).fetch);
    const page = await pageOf(view, MIA.personId);
    expect(page).toContain('Whole business');
    expect(page).toContain('Tasks: Edit');
    expect(page).toContain('Docs: View');
    expect(mainText(view, '[data-access="person"]')).not.toMatch(RAW_CODE);
    const codes = view.all('[data-access="person"] [data-code]').map((code) => code.textContent);
    expect(codes).toContain('task:write');
  });

  it('gives each scope its own policy row, and one client per chip', async () => {
    const view = await open(server([json(access([ADA, MIA_ON_CLIENTS]))]).fetch);
    await openPerson(view, MIA.personId);
    const policies = view.all('[data-access="person"] [data-policy]');
    expect(policies).toHaveLength(2);
    const onClients = policies.find((row) => row.textContent?.includes(ACME.name));
    expect(onClients?.textContent).toContain('Specific clients');
    expect(onClients?.textContent).toContain(BOLT.name);
    expect(onClients?.querySelectorAll('[data-applies-to]')).toHaveLength(2);
    const whole = policies.find((row) => row.textContent?.includes('Whole business'));
    expect(whole?.textContent).toContain('Docs');
  });
});

describe("Settings ▸ Access a person's page, its words", () => {
  it('says a money permission needs a second factor in the last hour, once', async () => {
    const payer = {
      ...MIA,
      permissions: [permissionOf('billing:decide', WHOLE, true), permissionOf('task:read', WHOLE)],
      grants: [grantOf('billing:decide', WHOLE, 'g-bill'), grantOf('task:read', WHOLE, 'g-read')],
    };
    const view = await open(server([json(access([ADA, payer]))]).fetch);
    await openPerson(view, MIA.personId);
    const mayDo = view.find('[data-access="may-do"]')?.textContent ?? '';
    expect(mayDo).toContain('Billing');
    expect(mayDo.match(/needs a second factor in the last hour/gu)).toHaveLength(1);
  });

  it("shows a client login's grants as policies with Remove, and no End access", async () => {
    const view = await open(server([json(access([ADA, MIA]))]).fetch);
    const page = await pageOf(view, CLEO.personId);
    expect(page).toContain('Specific clients');
    expect(page).toContain(ACME.name);
    expect(view.find('[data-access="person"] [data-end]')).toBeNull();
    expect(view.find('[data-access="person"] [data-policy-remove]')).not.toBeNull();
  });

  it('names a client the read does not list as that, never by its id', async () => {
    const stray = 'c-elsewhere-7d1c';
    const away = {
      ...MIA,
      permissions: [permissionOf('task:read', { kind: 'party', id: stray })],
      grants: [grantOf('task:read', { kind: 'party', id: stray }, 'g-stray')],
    };
    const view = await open(server([json(access([ADA, away]))]).fetch);
    const page = await pageOf(view, MIA.personId);
    expect(page).toContain('a client not listed here');
    expect(view.find('[data-screen="access"]')?.textContent).not.toContain(stray);
  });
});

describe("Settings ▸ Access a person's page, around it", () => {
  it("draws the invitation section and client privacy with the members list, never on a person's page", async () => {
    const view = await open(server([json(access([ADA, MIA]))], undefined, MANAGE_AND_SHARE).fetch);
    expect(view.find('[data-access-section="invitations"]')).not.toBeNull();
    expect(view.find('[data-access="client-privacy"]')).not.toBeNull();
    await openPerson(view, MIA.personId);
    expect(view.find('[data-access="person"]')).not.toBeNull();
    expect(view.find('[data-access-section="invitations"]')).toBeNull();
    expect(view.find('[data-access="client-privacy"]')).toBeNull();
    await view.click('[data-act="members"] button');
    expect(view.find('[data-access-section="invitations"]')).not.toBeNull();
  });

  it('goes back to the members list', async () => {
    const view = await open(server([json(access([ADA, MIA]))]).fetch);
    await openPerson(view, MIA.personId);
    await view.click('[data-act="members"] button');
    expect(view.find('[data-access="person"]')).toBeNull();
    expect(view.find('[data-access="members"]')).not.toBeNull();
  });
});

describe('Settings ▸ Access removal from a policy', () => {
  const AFTER = { ...MIA_ON_CLIENTS, grants: MIA_ON_CLIENTS.grants.slice(1) };

  it('removes one permission by its grant id, only once confirmed, then reads the list again', async () => {
    const api = server([json(access([ADA, MIA_ON_CLIENTS])), json(access([ADA, AFTER]))]);
    const view = await open(api.fetch);
    await openPerson(view, MIA.personId);
    const onClients = view
      .all('[data-access="person"] [data-policy]')
      .find((row) => row.textContent?.includes(ACME.name));
    const policy = (onClients as HTMLElement | undefined)?.dataset['policy'] ?? '';
    await view.click(`[data-policy="${policy}"] [data-policy-remove] button`);
    await view.click('[data-revoke-grant="g-acme-read"] button');
    expect(api.commands()).toEqual([]);
    expect(view.find('[data-confirm="revoke-grant"]')?.textContent).toContain(ACME.name);
    expect(mainText(view, '[data-confirm="revoke-grant"]')).not.toMatch(RAW_CODE);
    await view.click('[data-confirm="revoke-grant"] [data-act="revoke"] button');
    await settle();
    await settle();
    expect(api.commands()).toEqual([
      {
        url: '/api/b/alpha/access/revoke',
        body: expect.objectContaining({ grantId: 'g-acme-read' }),
      },
    ]);
    expect(api.calls.filter((call) => call.url.endsWith('/access/read'))).toHaveLength(2);
    expect(view.find('[data-revoke-grant="g-acme-read"]')).toBeNull();
  });

  it('shows a refused removal in the server words and changes nothing on the page', async () => {
    const api = server([json(access([ADA, MIA_ON_CLIENTS])), json(access([ADA, AFTER]))], () =>
      refusal('ACCESS_LAST_MANAGER', 409),
    );
    const view = await open(api.fetch);
    await openPerson(view, MIA.personId);
    const row = view
      .all('[data-access="person"] [data-policy]')
      .find((each) => each.textContent?.includes(ACME.name));
    const policy = (row as HTMLElement | undefined)?.dataset['policy'] ?? '';
    await view.click(`[data-policy="${policy}"] [data-policy-remove] button`);
    await view.click('[data-revoke-grant="g-acme-read"] button');
    await view.click('[data-confirm="revoke-grant"] [data-act="revoke"] button');
    await settle();
    await settle();
    expect(view.find('[data-access-outcome]')?.textContent).toContain('ACCESS_LAST_MANAGER');
    expect(api.calls.filter((call) => call.url.endsWith('/access/read'))).toHaveLength(1);
    expect(pageText(view)).toContain(ACME.name);
  });
});

describe('Settings ▸ Access End access on the person page', () => {
  it('sends access.end for that person once confirmed, then the list no longer shows them', async () => {
    const api = server([json(access([ADA, MIA])), json(access([ADA]))]);
    const view = await open(api.fetch);
    await openPerson(view, MIA.personId);
    await view.click(`[data-access="person"] [data-end="${MIA.personId}"] button`);
    expect(api.commands()).toEqual([]);
    await view.click('[data-confirm="end-access"] [data-act="end"] button');
    await settle();
    await settle();
    expect(api.commands()).toEqual([
      { url: '/api/b/alpha/access/end', body: expect.objectContaining({ holderId: MIA.personId }) },
    ]);
    expect(view.find('[data-access="person"]')).toBeNull();
    expect(view.find(`[data-access="members"] [data-person="${MIA.personId}"]`)).toBeNull();
  });
});

describe("Settings ▸ Access an agent's page", () => {
  it('revokes the delegation by its own id once confirmed, then returns to the members list', async () => {
    const api = server([json(access([ADA, MIA])), json(access([ADA, MIA], []))]);
    const view = await open(api.fetch);
    await openAgent(view, AGENT.delegationId);
    expect(pageText(view)).toContain(AGENT.purpose);
    expect(pageText(view)).toContain('Tasks');
    expect(pageText(view)).toContain('One record');
    expect(mainText(view, '[data-access="agent"]')).not.toMatch(RAW_CODE);
    await view.click(`[data-revoke="${AGENT.delegationId}"] button`);
    expect(api.commands()).toEqual([]);
    await view.click('[data-confirm="revoke-delegation"] [data-act="revoke"] button');
    await settle();
    await settle();
    expect(api.commands()).toEqual([
      {
        url: '/api/b/alpha/delegation/revoke',
        body: expect.objectContaining({ delegationId: AGENT.delegationId }),
      },
    ]);
    expect(view.find('[data-access="agent"]')).toBeNull();
    expect(view.find(`[data-agent="${AGENT.delegationId}"]`)).toBeNull();
  });

  it.each([
    [true, 'started: only the read, and said in words'],
    [false, 'waiting, or no launch: as before'],
  ])('says a delegation held to its run (%s) is %s', async (heldToRun) => {
    const agent = {
      ...AGENT,
      heldToRun,
      permissions: [{ ...AGENT.permissions[0], action: heldToRun ? 'read' : 'write' }],
    };
    const view = await open(server([json(access([ADA, MIA], [agent]))]).fetch);
    await openAgent(view, AGENT.delegationId);
    const words = view.find('[data-access="agent"] [data-held-to-run]')?.textContent;
    if (heldToRun) expect(words).toMatch(/has started.*cannot comment on the task or edit it/u);
    else expect(words).toBeUndefined();
  });
});
