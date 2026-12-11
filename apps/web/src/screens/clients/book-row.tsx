// SPDX-License-Identifier: AGPL-3.0-only
//
// One row of the Clients panel's book, and the search and count the panel
// draws over the rows (`../Clients.tsx`). A row shows the client's initials,
// its name (a door into its record where the panel opens one) and, under it,
// the industry its record holds. Its three doors are the mockup's: Tasks is
// the board filtered to that client, Docs is that client's own folder (made
// the first time it is opened), and Portal is drawn disabled, with a tooltip
// naming what brings it (R56).

import type { ReactElement } from 'react';
import { Icon, clientFacetId } from '@launchastro/ui';
import type { ClientListResult } from '../../../../../packages/core-wire/src/index.ts';
import { clientDocsAt } from '../../client-address.ts';
import { pathTo } from '../../routes.ts';

/** One client of the book, with the facts the read gave a team member. */
export type BookClient = ClientListResult['clients'][number];

const initials = (name: string): string =>
  name
    .replaceAll('&', ' ')
    .split(/\s+/u)
    .filter((word) => word !== '')
    .slice(0, 2)
    .map((word) => word.slice(0, 1).toUpperCase())
    .join('');

/** The industry a client's record holds, or null where the read gave none. */
const industryOf = (client: BookClient): string | null =>
  typeof client.industry === 'string' && client.industry.trim() !== ''
    ? client.industry.trim()
    : null;

/** The book's clients A to Z whose name or industry holds the query, whatever the case. */
export function search(clients: readonly BookClient[], query: string): readonly BookClient[] {
  const wanted = query.trim().toLowerCase();
  const holds = (text: string | null): boolean =>
    text !== null && text.toLowerCase().includes(wanted);
  return clients
    .filter((client) => wanted === '' || holds(client.name) || holds(industryOf(client)))
    .toSorted((a, b) => a.name.localeCompare(b.name));
}

/** A client's open tasks as the read counted them for this reader, or null where it gave none. */
const openOf = (client: BookClient): number | null =>
  typeof client.open === 'number' && Number.isSafeInteger(client.open) && client.open >= 0
    ? client.open
    : null;

/**
 * The count line: the clients shown of the book, and the open tasks across
 * those shown, said only when the read counted every client of the book (a
 * team member's answer), so a book read without counts never says "0 open".
 */
export function countLine(book: readonly BookClient[], shown: readonly BookClient[]): string {
  const clients = `${String(shown.length)} of ${String(book.length)} clients`;
  const counted = book.length > 0 && book.every((client) => openOf(client) !== null);
  if (!counted) return clients;
  const open = shown.reduce((sum, client) => sum + (openOf(client) ?? 0), 0);
  return `${clients} · ${String(open)} open`;
}

/** A door whose feature is not built yet: drawn, legible, never pressable (R56). */
function ComingDoor(props: {
  readonly icon: 'home' | 'document';
  readonly label: string;
  readonly reason: string;
}): ReactElement {
  return (
    <button
      className="clbook__door"
      type="button"
      disabled
      aria-label={`${props.label}: ${props.reason}`}
      title={props.reason}
    >
      <Icon name={props.icon} size="sm" />
    </button>
  );
}

/**
 * A row's three doors: Portal to come, Tasks to `place` by the dock's gesture
 * law, or as a link without a dock, and Docs to the client's own folder.
 */
function Doors(props: {
  readonly name: string;
  readonly place: string;
  readonly clientId: string;
}): ReactElement {
  const tasks = `Open Tasks, ${props.name}'s work`;
  const docs = `Open Docs, ${props.name}'s folder`;
  return (
    <span className="clbook__go">
      <ComingDoor
        icon="home"
        label={`${props.name}'s portal`}
        reason="Coming with the full client view"
      />
      <a
        className="clbook__door"
        href={props.place}
        data-dock-open="todos"
        data-dock-place={props.place}
        aria-label={tasks}
        title={tasks}
      >
        <Icon name="briefcase" size="sm" />
      </a>
      <a
        className="clbook__door"
        href={clientDocsAt(props.clientId)}
        aria-label={docs}
        title={docs}
      >
        <Icon name="document" size="sm" />
      </a>
    </span>
  );
}

/** The board filtered to one client, by the Client facet's key for its name. */
const boardOf = (name: string): string =>
  `${pathTo('agency:projects-board')}?${new URLSearchParams({ f: clientFacetId(name) }).toString()}`;

export function ClientRow(props: {
  readonly client: BookClient;
  readonly onOpen?: ((clientId: string) => void) | undefined;
}): ReactElement {
  const { name, clientId } = props.client;
  const industry = industryOf(props.client);
  const { onOpen } = props;
  return (
    <>
      <div className="clbook__row">
        <span className="clbook__tile" aria-hidden="true">
          {initials(name)}
        </span>
        <span className="clbook__who">
          {onOpen === undefined ? (
            <span className="clbook__name">{name}</span>
          ) : (
            <button
              className="btn btn--text clbook__name"
              type="button"
              aria-label={`Open ${name}'s record`}
              onClick={() => {
                onOpen(clientId);
              }}
            >
              {name}
            </button>
          )}
          {industry === null ? null : <span className="clbook__industry">{industry}</span>}
        </span>
      </div>
      <Doors name={name} place={boardOf(name)} clientId={clientId} />
    </>
  );
}
