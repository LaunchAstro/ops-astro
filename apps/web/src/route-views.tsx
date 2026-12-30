// SPDX-License-Identifier: AGPL-3.0-only
//
// What the manifest draws (MP-2-1): the rail and tab row for an address, with
// the section lit (MP-2-2, MP-2-6, MP-2-9), the client in the strip, the one
// shared state for a page not built yet (MP-2-10), the one refusal for a
// client address the person holds no grant on, the frame for a client's own
// login, and the answer for an address nothing resolves.

import { mayOffer, type HeldKeys } from './data/held-keys.ts';
import type { ReactElement } from 'react';
import { Empty, type RailEntry, type StripClient, type TabEntry } from '@launchastro/ui';
import {
  CLIENT_PAGES,
  CROSS_FACE,
  SECTIONS,
  fill,
  pageAt,
  type ClientAccess,
  type Page,
  type PageMatch,
  type Section,
} from './manifest.ts';
import { isLegacy } from './legacy.ts';
import { RAIL_GLYPHS } from './rail-glyphs.ts';
import { decoded } from './address-segment.ts';
import { matchRoute, pathTo, type RouteMatch } from './routes.ts';
import { RecordState } from './views/record-state.tsx';
import type { SessionPortal } from '../../../packages/core-wire/src/index.ts';

/**
 * Built screens that are not manifest pages, and the rail section each sits
 * in, so the current section is lit on every address (MP-2-2).
 */
const SECTION_OF_ROUTE: Readonly<Record<string, string>> = {
  'agency:task-detail': 'agency:projects',
  'agency:map': 'agency:projects',
  'agency:review-workspace': 'agency:projects',
};

/**
 * Sections left off the rail for now. Their addresses still open when typed,
 * and their tabs still draw there.
 */
const HIDDEN_FROM_RAIL: ReadonlySet<string> = new Set(['agency:dashboard', 'agency:connections']);

const namespaceSections = (namespace: Section['namespace']): readonly Section[] =>
  SECTIONS.filter((each) => each.namespace === namespace && each.navigable);

/**
 * The rail section the address sits in: the one holding its manifest page; for
 * a built screen outside the manifest, the one it is declared under; for a
 * utility page such as the booking page, the section whose page addresses are
 * the longest start of it.
 */
export function sectionAt(at: PageMatch | null, route: RouteMatch | null): Section | null {
  const declared = route === null ? undefined : SECTION_OF_ROUTE[route.id];
  if (declared !== undefined) {
    return SECTIONS.find((each) => `${each.namespace}:${each.id}` === declared) ?? null;
  }
  if (at === null) return null;
  const holder = namespaceSections(at.page.namespace).find((each) => each.pages.includes(at.page));
  if (holder !== undefined) return holder;
  const address = fill(at.page.path, at.client);
  let best: { readonly section: Section; readonly length: number } | null = null;
  for (const section of namespaceSections(at.page.namespace)) {
    for (const page of section.tabs) {
      const path = fill(page.path, at.client);
      if (address.startsWith(path) && path.length > (best?.length ?? 0)) {
        best = { section, length: path.length };
      }
    }
  }
  return best?.section ?? null;
}

/**
 * The key a rail section needs before it is offered (#2579): a person holding
 * none is not shown the section. The server still refuses on its own.
 */
const SECTION_KEYS: Readonly<Record<string, string>> = {
  'agency:docs': 'docs:read',
};

/**
 * The key a tab needs before it is offered (#2602): Maps is for administrators.
 * The address still draws when typed; the server's own checks are unchanged.
 */
const TAB_KEYS: Readonly<Record<string, string>> = {
  'agency:projects/maps': 'access:manage',
  'agency:clients/forms': 'settings:read',
};

/** A refused address gets no rail: one naming another client would say what the refusal hides. */
export function railFor(
  at: PageMatch | null,
  refused: boolean,
  lit: Section | null = null,
  here = '',
  held: HeldKeys = null,
): readonly RailEntry[] {
  if (refused) return [];
  const namespace = lit?.namespace ?? at?.page.namespace ?? 'agency';
  const offered = namespaceSections(namespace).filter(
    (each) =>
      !HIDDEN_FROM_RAIL.has(`${namespace}:${each.id}`) &&
      mayOffer(held, SECTION_KEYS[`${namespace}:${each.id}`]),
  );
  const rail = offered.map((each): RailEntry => {
    const href = fill(each.path, at?.client ?? null);
    const lights = each === lit;
    return {
      id: `${namespace}:${each.id}`,
      label: each.label,
      href,
      lit: lights,
      exact: lights && href === here,
      icon: RAIL_GLYPHS[`${namespace}:${each.id}`],
    };
  });
  const back = CROSS_FACE.find(([from, to]) => from === 'clients' && to === 'agency');
  return namespace === 'clients' && back !== undefined
    ? [{ id: 'clients:back', label: 'Back to Clients', href: back[2], kind: 'back' }, ...rail]
    : rail;
}

/** The current section's designed pages as tabs, or null for a section with one. */
export function tabsFor(
  at: PageMatch | null,
  section: Section | null,
  held: HeldKeys = null,
): { readonly id: string; readonly label: string; readonly entries: readonly TabEntry[] } | null {
  if (at === null || section === null) return null;
  // A tab the person holds no key for is not offered, unless it is the page they are on.
  const tabs = section.tabs.filter((each) => each === at.page || mayOffer(held, TAB_KEYS[each.id]));
  if (tabs.length < 2) return null;
  return {
    id: `${section.namespace}:${section.id}`,
    label: section.label,
    entries: tabs.map((each) => ({
      id: each.id,
      label: each.label,
      href: fill(each.path, at.client),
      current: each === at.page,
    })),
  };
}

/** Everything the frame draws that follows from the address and the client grants. */
export interface FrameAt {
  readonly match: RouteMatch | null;
  readonly at: PageMatch | null;
  /** A client the session may not open: no rail, tabs, identity or switch. */
  readonly refused: boolean;
  readonly rail: readonly RailEntry[];
  readonly tabs: ReturnType<typeof tabsFor> | null;
  readonly identity: StripClient | null;
  readonly face: 'agency' | 'client';
}

/** `businessKey` is the session's, or null signed out. */
export function frameAt(
  bare: string,
  businessKey: string | null,
  access: ClientAccess,
  held: HeldKeys = null,
): FrameAt {
  const match = matchRoute(bare);
  const at = pageAt(bare);
  const refused =
    at !== null && at.client !== null && (businessKey === null || !access(businessKey, at.client));
  const section = refused ? null : sectionAt(at, match);
  return {
    match,
    at,
    refused,
    rail: railFor(at, refused, section, bare, held),
    tabs: at === null || refused || businessKey === null ? null : tabsFor(at, section, held),
    identity: refused ? null : stripClient(at?.client ?? null),
    face: at?.page.namespace === 'portal' ? 'client' : 'agency',
  };
}

/**
 * The frame for a client's login (`session.portal`): its own onboarding pages open, and the pages
 * that need no sign-in (the legal pages, the enrolment page) draw as they do for anyone. Every
 * other address, sign-in, an unknown one and every other portal, client and agency page
 * included, is refused before any screen is drawn, so none of them is read. No rail, tabs or
 * face switch; the client's name is the portal's, never one read from the address.
 */
export function clientFrameAt(bare: string, portal: SessionPortal): FrameAt {
  const match = matchRoute(bare);
  const at = pageAt(bare);
  const own =
    portal.client !== null &&
    match !== null &&
    CLIENT_PAGES.some((id) => id === match.id) &&
    'client' in match.params &&
    match.params.client === portal.client.id;
  const open = match !== null && !match.route.authenticated && match.id !== 'agency:sign-in';
  const { client } = portal;
  return {
    match,
    at,
    refused: !own && !open,
    rail: [],
    tabs: null,
    identity: client === null ? null : { mark: client.name.slice(0, 1), name: client.name },
    face: 'client',
  };
}

const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/iu;

/**
 * The client's identity for the app strip, from the address's slug. Client
 * records arrive with MP-10-1; until then the slug is the only name held, so it
 * is shown in words, and only for a client the person may open.
 */
export function stripClient(slug: string | null): StripClient | null {
  const words = slug === null ? null : decoded(slug);
  // A client named by its id has no name in the address to show.
  if (words === null || UUID.test(words)) return null;
  const name = words
    .split('-')
    .filter((word) => word !== '')
    .map((word) => `${word.slice(0, 1).toUpperCase()}${word.slice(1)}`)
    .join(' ');
  return name === '' ? null : { mark: name.slice(0, 1), name };
}

/**
 * The one shared state for a page not built yet, typed or followed: no
 * placeholder page, no sibling cards and no ticket in its words (R2). Which
 * page and ticket it stands for stay on it for the record.
 */
export const PagePlaceholder = (props: { readonly page: Page }): ReactElement => (
  <div
    className="readstate"
    data-outcome="placeholder"
    data-page={props.page.id}
    data-ticket={props.page.ticket}
  >
    <div className="empty empty--block" data-voice="not-built">
      <p className="empty__title">Not here yet</p>
      <p className="empty__desc">This page isn&apos;t built yet.</p>
    </div>
  </div>
);

/** Another business's client, an ungranted one and a missing one all read the same. */
export const ClientRefused = (): ReactElement => (
  <RecordState
    subject="page"
    state={{
      outcome: 'denied',
      value: null,
      refusal: { refused: true, code: 'NOT_FOUND', names: [], fixes: [] },
      because: null,
      grantKey: 'refused',
    }}
  >
    {() => null}
  </RecordState>
);

// An unknown legacy address is not echoed: no legacy address reaches the interface (R5).
// Nor is a fragment: one may hold a link's token, and the path alone names the address.
export function NotFound(props: { readonly path: string }): ReactElement {
  const [path = ''] = props.path.split('#');
  return (
    <div className="readstate" data-outcome="not-found">
      <Empty
        title={`No screen is registered at ${isLegacy(props.path) ? 'this address' : path}.`}
        description="The route registry is the list the application resolves through. An address that is not in it does not resolve, which is a truer answer than a blank page."
        action={
          <a className="sb__addr" href={pathTo('agency:projects-board')}>
            Go to Tasks
          </a>
        }
      />
    </div>
  );
}

/** A signed-in person at `/sign-in`: the one empty state, with the way on. */
export function SignedInAlready(props: { readonly onGo: () => void }): ReactElement {
  return (
    <div className="readstate" data-outcome="ready">
      <Empty
        title="You are already signed in."
        action={
          <button className="btn btn--primary" type="button" onClick={props.onGo}>
            Go to Tasks
          </button>
        }
      />
    </div>
  );
}
