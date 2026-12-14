// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// Settings ▸ Access's grant screen, through the real App and client against
// the stand-in API of `access-screen-world.tsx`.
//
// What these prove: the screen reads in plain words (a scope picker with a
// line under each choice, areas with a count of rows giving access, a grid of
// permissions with View, Edit and Full access ticks under one set of headers,
// a blank where a permission offers no such level), with no `collection:action`
// code as the main text; one choice per row; nothing is sent until the review
// is confirmed; each action a level adds is one `access.grant` with the same
// body as before (clientId null over the whole business, each picked client's
// id otherwise), only where it is not held, one at a time, stopping at the
// first refusal with the server's words shown; the staff set is one
// `access.grant_preset`; and an archived client is never offered.

import { afterEach, describe, expect, it } from 'vitest';
import { settle } from './mount.tsx';
import {
  ACME,
  ADA,
  BOLT,
  CLEO,
  MIA,
  RAW_CODE,
  access,
  json,
  mainText,
  open,
  openPerson,
  refusal,
  server,
  unmountAll,
} from './access-screen-world.tsx';
import type { Mounted } from './mount.tsx';

afterEach(unmountAll);

const WHOLE = { kind: 'business', id: null };
/** Mia holding task:read over the whole business. */
const MIA_READS = {
  ...MIA,
  permissions: [{ collection: 'task', action: 'read', scope: WHOLE, stepUp: false }],
  grants: [{ grantId: 'g-mia-read', collection: 'task', action: 'read', scope: WHOLE }],
};

async function grantScreen(view: Mounted, personId = MIA.personId): Promise<void> {
  await openPerson(view, personId);
  await view.click('[data-access="person"] [data-act="give"] button');
}

const pick = (view: Mounted, collection: string, level: string) =>
  view.click(`[data-level-pick="${collection} ${level}"] button[role="checkbox"]`);

const checked = (view: Mounted, collection: string, level: string): string | null | undefined =>
  view
    .find(`[data-level-pick="${collection} ${level}"] button[role="checkbox"]`)
    ?.getAttribute('aria-checked');

const grantBody = (collection: string, action: string, clientId: string | null) => ({
  url: '/api/b/alpha/access/grant',
  body: expect.objectContaining({ holderId: MIA.personId, collection, action, clientId }),
});

async function expand(view: Mounted, area: string): Promise<void> {
  await view.click(`[data-area="${area}"] [data-area-toggle] button`);
}

async function review(view: Mounted): Promise<void> {
  await view.click('[data-access="grant"] [data-act="review"] button');
}

async function send(view: Mounted): Promise<void> {
  await view.click('[data-confirm="grant"] [data-act="send"] button');
  for (let turn = 0; turn < 6; turn += 1) {
    // eslint-disable-next-line no-await-in-loop -- each grant is answered before the next is sent
    await settle();
  }
}

describe('Settings ▸ Access grant screen, its words', () => {
  it('opens from a team member page with a scope picker, a line under each choice, and no code as main text', async () => {
    const view = await open(server([json(access([ADA, MIA_READS]))]).fetch);
    await grantScreen(view);
    expect(view.find('[data-access="grant"]')?.textContent).toContain(MIA.name);
    await view.click('[data-scope-picker] .sel > button');
    const options = view.all('[data-scope-option]').map((each) => each.textContent ?? '');
    expect(options).toHaveLength(2);
    expect(options[0]).toContain('Whole business');
    expect(options[0]).toContain('Everything in the business');
    expect(options[1]).toContain('Specific clients');
    expect(options[1]).toContain('Only the clients you pick');
    await expand(view, 'tasks');
    await expand(view, 'money');
    expect(mainText(view, '[data-access="grant"]')).not.toMatch(RAW_CODE);
  });

  it('heads one column of level ticks View, Edit and Full access, with no No access box', async () => {
    const view = await open(server([json(access([ADA, MIA]))]).fetch);
    await grantScreen(view);
    expect(view.find('[data-grid] .permgrid__head')?.textContent).toBe(
      'PermissionViewEditFull access',
    );
    await expand(view, 'tasks');
    const ticks = view.all('[data-permission="task"] [data-level-pick]');
    expect(ticks.map((each) => each.textContent)).toEqual(['View', 'Edit', 'Full access']);
    expect(view.find('[data-permission="task"]')?.textContent).not.toContain('No access');
  });

  it('groups permissions in collapsed areas, each counting the rows that give any access', async () => {
    const view = await open(server([json(access([ADA, MIA_READS]))]).fetch);
    await grantScreen(view);
    expect(view.find('[data-area="tasks"] [data-permission]')).toBeNull();
    expect(view.find('[data-area="tasks"] [data-area-count]')?.textContent).toBe('1/4');
    expect(view.find('[data-area="money"] [data-area-count]')?.textContent).toBe('0/5');
    await expand(view, 'tasks');
    const row = view.find('[data-permission="task"]')?.textContent ?? '';
    expect(row).toContain('Tasks');
    expect(row).toContain('See, make and change tasks');
    // Read alone is no level: Custom, with no level ticked.
    expect(view.find('[data-permission="task"] [data-row-custom]')?.textContent).toBe('Custom');
    for (const level of ['view', 'edit', 'full'])
      expect(checked(view, 'task', level)).toBe('false');
    await pick(view, 'review', 'view');
    expect(view.find('[data-area="tasks"] [data-area-count]')?.textContent).toBe('2/4');
  });
});

describe('Settings ▸ Access grant screen, one choice per row', () => {
  it('offers only the levels a permission has, a blank elsewhere, and one tick at a time', async () => {
    const view = await open(server([json(access([ADA, MIA]))]).fetch);
    await grantScreen(view);
    await expand(view, 'tasks');
    expect(view.find('[data-level-pick="tag view"]')).toBeNull();
    expect(view.all('[data-permission="tag"] .permgrid__cell')).toHaveLength(3);
    await pick(view, 'tag', 'edit');
    await pick(view, 'tag', 'full');
    expect(checked(view, 'tag', 'edit')).toBe('false');
    expect(checked(view, 'tag', 'full')).toBe('true');
    await pick(view, 'tag', 'full');
    expect(checked(view, 'tag', 'full')).toBe('false');
    expect(
      view.find('[data-access="grant"] [data-act="review"] button')?.hasAttribute('disabled'),
    ).toBe(true);
  });

  it('says which money levels need a second factor in the last hour, and on no other row', async () => {
    const view = await open(server([json(access([ADA, MIA]))]).fetch);
    await grantScreen(view);
    await expand(view, 'money');
    expect(view.find('[data-permission="billing"]')?.textContent).toContain(
      'Edit and Full access need a second factor in the last hour.',
    );
    expect(view.find('[data-permission="spend"]')?.textContent).toContain(
      'Full access needs a second factor in the last hour.',
    );
    expect(view.find('[data-permission="finance"]')?.textContent).not.toContain('second factor');
  });

  it('finds permissions by search, opening the areas that hold them', async () => {
    const view = await open(server([json(access([ADA, MIA]))]).fetch);
    await grantScreen(view);
    await view.type('[data-access="grant"] input[type="search"]', 'invoice');
    expect(view.find('[data-permission="billing"]')).not.toBeNull();
    expect(view.find('[data-permission="task"]')).toBeNull();
    expect(view.find('[data-area="tasks"]')).toBeNull();
  });

  it('offers no Give access on a client login page', async () => {
    const view = await open(server([json(access([ADA, MIA]))]).fetch);
    await openPerson(view, CLEO.personId);
    expect(view.find('[data-access="person"]')).not.toBeNull();
    expect(view.find('[data-access="person"] [data-act="give"]')).toBeNull();
  });
});

describe('Settings ▸ Access grant screen, what it sends', () => {
  it('sends one access.grant per action a level adds over the whole business, only once the review is confirmed', async () => {
    const api = server([json(access([ADA, MIA_READS]))]);
    const view = await open(api.fetch);
    await grantScreen(view);
    await expand(view, 'tasks');
    await pick(view, 'task', 'view');
    await review(view);
    const summary = view.find('[data-confirm="grant"]')?.textContent ?? '';
    expect(summary).toContain('Tasks: Comment');
    expect(summary).toContain('Whole business');
    expect(mainText(view, '[data-confirm="grant"]')).not.toMatch(RAW_CODE);
    expect(api.commands()).toEqual([]);
    await send(view);
    expect(api.commands()).toEqual([grantBody('task', 'comment', null)]);
    expect(api.calls.filter((call) => call.url.endsWith('/access/read'))).toHaveLength(2);
    expect(view.find('[data-access-outcome="done"]')?.textContent).toContain(MIA.name);
  });

  it('sends one access.grant per picked client, never offering an archived client', async () => {
    const archived = { ...access([ADA, MIA]), clientRecords: [ACME, { ...BOLT, archived: true }] };
    const api = server([json(archived)]);
    const view = await open(api.fetch);
    await grantScreen(view);
    await view.click('[data-scope-picker] .sel > button');
    await view.click('[data-scope-option="clients"]');
    expect(view.find(`[data-client-pick="${BOLT.clientId}"]`)).toBeNull();
    await view.click(`[data-client-pick="${ACME.clientId}"] button[role="checkbox"]`);
    await expand(view, 'tasks');
    await pick(view, 'task', 'view');
    await review(view);
    expect(view.find('[data-confirm="grant"]')?.textContent).toContain(ACME.name);
    await send(view);
    expect(api.commands()).toEqual([
      grantBody('task', 'read', ACME.clientId),
      grantBody('task', 'comment', ACME.clientId),
    ]);
  });
});

describe('Settings ▸ Access grant screen, a refusal', () => {
  it('stops at the first refusal, shows it in the server words, reads the list again, and sends only what is still missing', async () => {
    let answered = 0;
    const holdsRead = { ...MIA_READS };
    const api = server([json(access([ADA, MIA])), json(access([ADA, holdsRead]))], () => {
      answered += 1;
      return answered === 2
        ? refusal('SCOPE_NOT_GRANTED', 403)
        : json({ recordId: 'g', revision: 1 });
    });
    const view = await open(api.fetch);
    await grantScreen(view);
    await expand(view, 'tasks');
    await pick(view, 'task', 'view');
    await review(view);
    await send(view);
    expect(api.commands()).toHaveLength(2);
    expect(view.find('[data-access-outcome="refused"]')?.textContent).toContain(
      'SCOPE_NOT_GRANTED',
    );
    expect(api.calls.filter((call) => call.url.endsWith('/access/read'))).toHaveLength(2);
    // The review stays, now naming only what the read does not hold.
    expect(view.find('[data-confirm="grant"]')?.textContent).toContain('Tasks: Comment');
    expect(view.find('[data-confirm="grant"]')?.textContent).not.toContain('Read');
    await send(view);
    expect(api.commands()).toEqual([
      grantBody('task', 'read', null),
      grantBody('task', 'comment', null),
      grantBody('task', 'comment', null),
    ]);
  });
});

describe('Settings ▸ Access grant screen, calling it off', () => {
  it('sends nothing when the review is called off, and closes a review when a choice changes', async () => {
    const api = server([json(access([ADA, MIA]))]);
    const view = await open(api.fetch);
    await grantScreen(view);
    await expand(view, 'tasks');
    await pick(view, 'task', 'view');
    await review(view);
    await view.click('[data-confirm="grant"] [data-act="back"] button');
    expect(view.find('[data-confirm="grant"]')).toBeNull();
    await review(view);
    await pick(view, 'review', 'view');
    expect(view.find('[data-confirm="grant"]')).toBeNull();
    expect(api.commands()).toEqual([]);
  });

  it('gives the staff set in one access.grant_preset, once confirmed', async () => {
    const api = server([json(access([ADA, MIA]))]);
    const view = await open(api.fetch);
    await grantScreen(view);
    await view.click('[data-bulk] .sel > button');
    await view.click('[data-bulk-option="staff"]');
    expect(view.find('[data-confirm="grant"]')?.textContent).toContain('staff set');
    expect(api.commands()).toEqual([]);
    await send(view);
    expect(api.commands()).toEqual([
      {
        url: '/api/b/alpha/access/grant_preset',
        body: expect.objectContaining({ holderId: MIA.personId, preset: 'staff' }),
      },
    ]);
  });
});
