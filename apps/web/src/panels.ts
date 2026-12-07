// SPDX-License-Identifier: AGPL-3.0-only
//
// THE PANEL REGISTRY. A panel is not a route, which is why it is a second
// registry rather than a row in the first: a panel is reachable from every page
// while a route is reachable from one address, and folding the two into one
// list would lose that distinction.
//
// **The identifier is frozen and the label is not.** The pinned estate's own
// rule: labels rename freely, identifiers never, because the stored open-set,
// the rail's declared order and the body class all cite the identifier.
//
// Registration is eager and must stay eager. A lazy registration would mean the
// seams a panel publishes do not exist until somebody opens it — a defect no
// gate would catch, because opening the panel is the act that would make the
// seam appear.
//
// **The rail's order is one declared list, and nothing else orders it.** A
// registration is keyed by its id and carries no rank, so the order it was
// written in cannot leak onto the rail. The list is DR-59's, top to bottom,
// with the mockup's ids (`dock.js` `ORDER` runs bottom to top). Settings has
// its own page and no shipped dock tab (R20261012). Its frozen id remains
// parseable for older stored open sets and explicitly supplied registries;
// removing a registration never redefines an identifier.
//
// **Only a panel with a body gets a tab (R34).** `route` is required and is a
// `StaticRouteId`, so a registration names a route `routes.ts` serves at an
// address with no parameters, and the tab has somewhere to arrive. The route
// must also need a session: an authenticated route has a screen that reads the
// business's records, and a public one such as sign-in reads none, so a
// registration pointing there draws no tab. The Agent drawer (MP-7-11), `ai`,
// has an id and a rank and no registration: it has no address of its own, so
// the dock draws it itself (`dock/agent-dock.ts`), as it draws `task`.
//
// **A count chip is derived as the tab is built**, from the count its store
// reports, so it paints at load rather than after the first open (D-18), and
// is printed whole: 120 reads "120", never "99+". No count, or zero, no chip.

import type { GlyphName } from '@launchastro/ui';
import { ROUTES, type StaticRouteId } from './routes.ts';

export const PANEL_RANK = Object.freeze([
  'ai',
  'notifs',
  'team',
  'clients',
  'todos',
  'task',
  'marks',
  'notes',
  'settings',
] as const);

export type PanelId = (typeof PANEL_RANK)[number];

export interface PanelRegistration {
  readonly label: string;
  /** Announced on the panel element itself. */
  readonly ariaLabel: string;
  /** The route that draws the panel's surface at an address of its own. */
  readonly route: StaticRouteId;
  /** The dock tab's glyph, the one the mockup registers for this panel; the grid glyph when none is named. */
  readonly icon?: GlyphName;
  /** The tenant's own close. */
  readonly onClose?: () => void;
}

export type PanelRegistry = { readonly [Id in PanelId]?: PanelRegistration };

export interface PanelTab {
  readonly id: PanelId;
  readonly label: string;
  readonly icon: GlyphName | undefined;
  readonly route: StaticRouteId;
  /** The chip's text, or null when there is nothing to count. */
  readonly count: string | null;
}

export const PANELS: PanelRegistry = {
  notifs: {
    label: 'Notifications',
    ariaLabel: 'Notifications: what is waiting on you',
    route: 'agency:inbox',
    icon: 'bell',
  },
  team: {
    label: 'Team',
    ariaLabel: 'Team: who is here and who is away',
    route: 'agency:team',
    icon: 'comments',
  },
  // The client book: the business's clients from client.list (screens/Clients.tsx).
  clients: {
    label: 'Clients',
    ariaLabel: 'Clients: the client book',
    route: 'agency:clients',
    icon: 'users',
  },
  // My tasks (MP-7-1, SL07; #2588): the tasks assigned to the person, under one person's glyph.
  todos: {
    label: 'My tasks',
    ariaLabel: 'My tasks: the tasks assigned to you',
    route: 'agency:todos',
    icon: 'user',
  },
};

const IDS: ReadonlySet<string> = new Set(PANEL_RANK);

/** Parses an id arriving from outside the type system, such as a stored open set. */
export function isPanelId(value: string): value is PanelId {
  return IDS.has(value);
}

export function dockTabs(
  counts: { readonly [Id in PanelId]?: number } = {},
  registry: PanelRegistry = PANELS,
): readonly PanelTab[] {
  return PANEL_RANK.flatMap((id) => {
    const panel = registry[id];
    if (panel === undefined || !ROUTES[panel.route].authenticated) return [];
    const count = counts[id] ?? 0;
    return [
      {
        id,
        label: panel.label,
        icon: panel.icon,
        route: panel.route,
        count: count > 0 ? String(count) : null,
      },
    ];
  });
}
