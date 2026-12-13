// SPDX-License-Identifier: AGPL-3.0-only
//
// The stand-in world Settings ▸ Access is drawn in by the C32 and C58 screen
// cases: one business, two client records, a teammate with no permission, a
// client on a share and an agent on a live delegation, in the shapes
// `access.read` answers (`tests/reads/effective-permissions.test.ts` pins them
// on the real server). The API is a stub that records every call.

import { expect } from 'vitest';
import type { ReactElement } from 'react';
import { App } from '../../apps/web/src/App.tsx';
import { SessionStore } from '../../apps/web/src/session/token.ts';
import { mount, settle, type Mounted } from './mount.tsx';

export const SESSION = {
  portal: null,
  token: 'the-live-token',
  businessKey: 'alpha',
  email: 'ada@alpha.local',
};

export const ACME = { clientId: 'c-acme', name: 'Acme Dental' };
export const BOLT = { clientId: 'c-bolt', name: 'Bolt Physio' };

export const ADA = {
  personId: 'p-ada',
  name: 'Ada Alpha',
  permissions: [{ collection: 'access', action: 'manage', scope: { kind: 'business', id: null } }],
  grants: [
    {
      grantId: 'g-ada-access',
      collection: 'access',
      action: 'manage',
      scope: { kind: 'business', id: null },
    },
  ],
};
export const MIA = { personId: 'p-mia', name: 'Mia Alpha', permissions: [], grants: [] };
export const CLEO = {
  personId: 'p-cleo',
  name: 'Cleo Client',
  permissions: [
    { collection: 'task', action: 'read', scope: { kind: 'party', id: ACME.clientId } },
  ],
  grants: [
    {
      grantId: 'g-cleo-acme',
      collection: 'task',
      action: 'read',
      scope: { kind: 'party', id: ACME.clientId },
    },
  ],
};
export const AGENT = {
  agentActorId: 'a-1',
  delegationId: 'd-1',
  purpose: 'Draft the weekly report',
  person: { personId: ADA.personId, name: ADA.name },
  expiresAt: '2026-10-01T00:00:00.000Z',
  permissions: [{ collection: 'task', action: 'write', scope: { kind: 'record', id: 't-1' } }],
};

export const MIA_ON_ACME = {
  ...MIA,
  permissions: [
    { collection: 'task', action: 'read', scope: { kind: 'party', id: ACME.clientId } },
  ],
};

export const access = (team: readonly unknown[], agents: readonly unknown[] = [AGENT]) => ({
  ok: true,
  team,
  clients: [CLEO],
  agents,
  clientRecords: [ACME, BOLT],
  clientPrivacy: [ACME, BOLT].map(({ clientId }) => ({
    clientId,
    modelEgress: false,
    providers: [],
    handlesHealth: false,
    noAgentEdits: false,
  })),
});

export const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export const refusal = (code: string, status: number): Response =>
  json({ refused: true, code, names: [], fixes: [] }, status);

/** An answer the case gives when it chooses, so an act stays out until then. */
export function heldAnswer() {
  let give: ((response: Response) => void) | null = null;
  const promise = new Promise<Response>((resolve) => {
    give = resolve;
  });
  return { promise, resolve: (response: Response) => give?.(response) };
}

interface Call {
  readonly url: string;
  readonly body: Record<string, unknown>;
}

/** What Ada holds by default: `access:manage`, which Settings ▸ Access asks, and no `access:share`. */
export const MANAGE_ONLY = [{ collection: 'access', action: 'manage' }];
/** Ada holding `access:share` too, which an invitation asks (C39-T). */
export const MANAGE_AND_SHARE = [...MANAGE_ONLY, { collection: 'access', action: 'share' }];
/** `access:share` without `access:manage`: no administrator's invitation. */
export const SHARE_ONLY = [{ collection: 'access', action: 'share' }];

/** The key `access.read` asks on the server. */
const manages = (grants: readonly { readonly collection: string; readonly action: string }[]) =>
  grants.some((each) => each.collection === 'access' && each.action === 'manage');

/** The frame's own reads, none of them this screen's call; undefined for any other URL. */
function frameAnswer(
  at: string,
  grants: readonly { readonly collection: string; readonly action: string }[],
): Response | undefined {
  if (at.endsWith('/team/list')) {
    // Ada is this world's internal reader; access:manage grants no roster read.
    const readsPeople = grants.some(
      (grant) => grant.collection === 'person' && grant.action === 'read',
    );
    return readsPeople
      ? json({
          ok: true,
          you: ADA.personId,
          people: [{ personId: ADA.personId, name: ADA.name, availability: null }],
        })
      : refusal('SCOPE_NOT_GRANTED', 403);
  }

  // The frame's person menu (C23) asks who is signed in, and the frame reads
  // the person's appearance (MP-2-11).
  if (at.endsWith('/session/person')) return json({ ok: true, person: {} });
  if (at.endsWith('/preference/read')) return json({ ok: true, preferences: {} });
  if (at.endsWith('/time/running')) return json({ ok: true, running: null });
  // The dock bell's owed count (MP-7-3) and its board topic are the frame's too.
  if (at.endsWith('/inbox/count')) return json({ ok: true, owed: 0 });
  // As is the Team tab's unread (C71).
  if (at.endsWith('/chat/conversations')) return json({ ok: true, conversations: [] });
  if (at.includes('/live?')) return new Response(null, { status: 503 });
  return undefined;
}

/**
 * A stand-in API: `reads` answers `access.read` in turn (the last one repeats)
 * and, as the server does, refuses it to grants without `access:manage`;
 * `write` answers every command, and `session.capabilities` answers `grants`.
 */
export function server(
  reads: readonly Response[],
  write: () => Response | Promise<Response> = () => json({ recordId: 'r', revision: 1 }),
  grants: readonly { readonly collection: string; readonly action: string }[] = MANAGE_ONLY,
  invitations: readonly unknown[] = [],
) {
  const calls: Call[] = [];
  const lists: string[] = [];
  let read = 0;
  const answers = manages(grants) ? reads : [refusal('SCOPE_NOT_GRANTED', 403)];
  const fetch = ((url: string | URL, init?: RequestInit) => {
    const at = String(url);
    const frame = frameAnswer(at, grants);
    if (frame !== undefined) return Promise.resolve(frame);
    if (at.endsWith('/invitation/list')) {
      lists.push(at);
      return Promise.resolve(json({ ok: true, invitations }));
    }
    if (at.endsWith('/session/capabilities')) {
      return Promise.resolve(
        json({ ok: true, personId: ADA.personId, businessKey: 'alpha', grants }),
      );
    }
    calls.push({
      url: at,
      body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
    });
    if (at.endsWith('/access/read')) {
      const answer = answers[Math.min(read, answers.length - 1)];
      read += 1;
      return Promise.resolve(answer?.clone() ?? refusal('NOT_FOUND', 404));
    }
    return Promise.resolve(write());
  }) as unknown as typeof globalThis.fetch;
  return {
    fetch,
    calls,
    lists,
    commands: () => calls.filter((call) => !call.url.endsWith('/access/read')),
  };
}

/** Mounted views, unmounted after each case whether it passed or not. */
export const live: Mounted[] = [];
export const unmountAll = async (): Promise<void> => {
  await Promise.all(live.splice(0).map((view) => view.unmount()));
};

export async function open(
  fetch: typeof globalThis.fetch,
  path = '/settings/access/',
): Promise<Mounted> {
  const held = new Map([['ops-astro.session', JSON.stringify(SESSION)]]);
  const sessions = new SessionStore({
    getItem: (key) => held.get(key) ?? null,
    setItem: (key, value) => {
      held.set(key, value);
    },
    removeItem: (key) => {
      held.delete(key);
    },
  });
  const element: ReactElement = (
    <App
      path={path}
      navigate={() => {
        // One address for the whole case.
      }}
      sessions={sessions}
      gotrueUrl="http://identity.invalid"
      apiOrigin=""
      fetch={fetch}
      storage={window.sessionStorage}
    />
  );
  const view = await mount(element);
  live.push(view);
  await settle();
  await settle();
  return view;
}

/** A person's row on the members list, as text. */
export const rowOf = (view: Mounted, personId: string): string =>
  view.find(`[data-access="members"] [data-person="${personId}"]`)?.closest('tr')?.textContent ??
  '';

/** Open a person's page from the members list, the way a person does. */
export async function openPerson(view: Mounted, personId: string): Promise<void> {
  await view.click(`[data-access="members"] [data-person="${personId}"] button`);
}

/** Open an agent's page from the members list. */
export async function openAgent(view: Mounted, delegationId: string): Promise<void> {
  await view.click(`[data-access="members"] [data-agent="${delegationId}"] button`);
}

/**
 * Open a person's page and the Remove list of the policy holding one grant,
 * so that grant's own Remove can be pressed.
 */
export async function showGrant(view: Mounted, personId: string, grantId: string): Promise<void> {
  if (view.find(`[data-person-page="${personId}"]`) === null) await openPerson(view, personId);
  if (view.find(`[data-revoke-grant="${grantId}"]`) !== null) return;
  for (const policy of view.all('[data-access="person"] [data-policy]')) {
    const id = (policy as HTMLElement).dataset['policy'] ?? '';
    // eslint-disable-next-line no-await-in-loop -- one policy's list open at a time, as a person opens them
    await view.click(`[data-policy="${id}"] [data-policy-remove] button`);
    if (view.find(`[data-revoke-grant="${grantId}"]`) !== null) return;
  }
}

/** Open an agent's page unless it is open, then press its Revoke delegation. */
export async function pressRevokeDelegation(view: Mounted, delegationId: string): Promise<void> {
  if (view.find('[data-access="agent"]') === null) await openAgent(view, delegationId);
  await view.click(`[data-revoke="${delegationId}"] button`);
}

/** Open a person's page unless it is open, then press End access. */
export async function pressEnd(view: Mounted, personId: string): Promise<void> {
  if (view.find(`[data-person-page="${personId}"]`) === null) await openPerson(view, personId);
  await view.click(`[data-end="${personId}"] button`);
}

/** The open person or agent page, as text. */
export const pageText = (view: Mounted): string =>
  view.find('[data-access="person"], [data-access="agent"]')?.textContent ?? '';

/** Open a person's page and give it back as text. */
export async function pageOf(view: Mounted, personId: string): Promise<string> {
  await openPerson(view, personId);
  return pageText(view);
}

/**
 * The screen's text with each small support code taken out: what a person
 * reads as the main text. A `collection:action` code left in it is a raw
 * code shown as main text.
 */
export function mainText(view: Mounted, selector = '[data-screen="access"]'): string {
  const root = view.find(`${selector}`);
  const copy = root?.cloneNode(true) as Element | undefined;
  copy?.querySelectorAll('[data-code]').forEach((code) => code.remove());
  return copy?.textContent ?? '';
}

/** A `collection:action` code anywhere in a text. */
export const RAW_CODE = /\b[a-z]+:[a-z]+\b/u;

/** Choose an option of a kit select by its label, the way a person does. */
export async function choose(view: Mounted, field: string, label: string): Promise<void> {
  await view.click(`[data-field="${field}"] button.sel__btn`);
  const option = view
    .all(`[data-field="${field}"] [role="option"]`)
    .find((each) => each.textContent === label);
  expect(option, `${field}: ${label}`).toBeDefined();
  await view.click(`#${option?.id ?? ''}`);
}
