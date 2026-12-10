// SPDX-License-Identifier: AGPL-3.0-only
//
// THE CLIENTS PANEL (DOCK.md section 2; the dock's `clients`): the client book
// as a list kept beside any page, and at `/clients/` that list in full-page
// form until MP-8-5's CRM board takes the address.
//
// The book is the business's own clients as `client.list` (C32) names them:
// those the reader's grants reach, A to Z, each with its industry under the
// name where its record holds one. A search finds a client by name or by
// industry. The count counts the book it draws, never a second total: the
// clients shown of the book, and the open tasks across those shown as the read
// counted them for this reader, said only when the read gave every one its
// count. A search that finds nothing says so in a sentence (D-6). Nothing in
// it is made up.
//
// **Add client** sends `client.create` with the typed name, under the server's
// own check (`record:write`, never an agent's); a refusal is quoted in the
// server's words and a landed one rereads the book. One typed name is one
// attempt: a send whose answer was lost keeps its `operationId` until an
// answer comes back, so pressing Add again on that name, even after editing
// it and back, is the same attempt and the server replays the client it made.
// The book and the form are keyed on the grant, so an answer from before a
// business or person switch touches nothing after it.
//
// A row has the mockup's three doors. Tasks is the board filtered to that
// client (`/projects/?f=client:"<name>"`, the board's Client facet), by the
// dock's gesture law when the Tasks panel is registered (plain solos, shift
// stacks) and as a link when it is not. The board names a row's client only
// where the reader's grants reach it, as `client.list` does. Portal and Docs
// are drawn disabled, each with a tooltip naming what brings it (R56): the
// full client view, and the client's own Docs folder. A press on a client's
// name walks into its record in the panel (#2642, `clients/ClientRecord.tsx`),
// and All clients walks back. Not drawn: waiting messages, which no read
// serves yet.
//
// Opened at a client (CS-7.29: an inbox group head's door, `/clients/?client=`),
// the panel marks that client above the book, by the name the read gives. A
// client the read leaves out, gone or another business's, is said in a
// sentence that names nothing of it. Opened at another client, the panel asks
// `client.list` again and marks nothing until that read answers.

import { useState, type ReactElement } from 'react';
import { Icon, clientFacetId } from '@launchastro/ui';
import type { ClientListResult } from '../../../../packages/core-wire/src/index.ts';
import { useRead } from '../data/use-read.ts';
import type { CallResult, OperationsClient } from '../operations/client.ts';
import { RecordState } from '../views/record-state.tsx';
import { pathTo } from '../routes.ts';
import { AddClient } from './clients/add-client.tsx';
import { ClientRecord } from './clients/ClientRecord.tsx';

/** One client of the book, with the facts the read gave a team member. */
type BookClient = ClientListResult['clients'][number];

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
function search(clients: readonly BookClient[], query: string): readonly BookClient[] {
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
function countLine(book: readonly BookClient[], shown: readonly BookClient[]): string {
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
 * A row's three doors: Portal and Docs to come, and Tasks to `place` by the
 * dock's gesture law, or as a link without a dock.
 */
function Doors(props: { readonly name: string; readonly place: string }): ReactElement {
  const tasks = `Open Tasks, ${props.name}'s work`;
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
      <ComingDoor
        icon="document"
        label={`${props.name}'s docs`}
        reason="Coming with the client's Docs folder"
      />
    </span>
  );
}

/** The board filtered to one client, by the Client facet's key for its name. */
const boardOf = (name: string): string =>
  `${pathTo('agency:projects-board')}?${new URLSearchParams({ f: clientFacetId(name) }).toString()}`;

function ClientRow(props: {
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
      <Doors name={name} place={boardOf(name)} />
    </>
  );
}

/** The book as `client.list` answered it: search, the count, and the rows. */
export function Book(props: {
  readonly clients: readonly BookClient[];
  readonly onOpen?: (clientId: string) => void;
}): ReactElement {
  const [query, setQuery] = useState('');
  const shown = search(props.clients, query);
  const asked = query.trim();
  return (
    <>
      <div className="clbook__find">
        <input
          className="tf"
          type="search"
          aria-label="Search clients"
          placeholder="Search clients"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
          }}
        />
      </div>
      <p className="clbook__count">{countLine(props.clients, shown)}</p>
      {shown.length === 0 ? (
        <p className="clbook__empty">
          {asked === ''
            ? 'The book holds no clients yet.'
            : `No client in the book matches “${asked}”.`}
        </p>
      ) : (
        <ul className="clbook__list">
          {shown.map((client) => (
            <li key={client.clientId} className="clbook__item">
              <ClientRow client={client} onOpen={props.onOpen} />
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/** The client the panel was opened at, named only where `client.list` names it. */
function OpenedClient(props: {
  readonly clients: readonly BookClient[];
  readonly clientId: string;
  readonly onOpen: (clientId: string) => void;
}): ReactElement {
  const found = props.clients.find((each) => each.clientId === props.clientId);
  if (found === undefined) {
    return (
      <p className="clbook__opened clbook__empty">The client you opened is not in your book.</p>
    );
  }
  return (
    <div className="clbook__opened clbook__item" aria-current="true">
      <ClientRow client={found} onOpen={props.onOpen} />
    </div>
  );
}

/** An answer with no client list is not drawn as one: the book says it is unavailable. */
function listOrUnavailable(answer: CallResult<ClientListResult>): CallResult<ClientListResult> {
  if (!('ok' in answer) || Array.isArray(answer.value.clients)) return answer;
  return {
    unavailable: true,
    because: 'The API answered with something this screen could not read.',
  };
}

interface ClientsProps {
  readonly client: OperationsClient;
  readonly grantKey: string;
  /** The client the panel's place names (CS-7.29). */
  readonly at?: string | undefined;
}

/**
 * One business's book and Add client: a grant change, or the panel opened at
 * another client, starts both afresh, so no record or unsaved line carries across.
 */
export function ClientsScreen(props: ClientsProps): ReactElement {
  return <ClientsOf key={`${props.grantKey} ${props.at ?? ''}`} {...props} />;
}

function ClientsOf(props: ClientsProps): ReactElement {
  const { client } = props;
  // The client walked into, if any; the book stays read beneath it.
  const [opened, setOpened] = useState<string | null>(null);
  // A new opened client is read afresh: the book read for the last one may
  // name a client whose grant has since gone (CS-7.29).
  const { state, reload, own } = useRead<ClientListResult>({
    grantKey: props.grantKey,
    run: async () => listOrUnavailable(await client.read<ClientListResult>('client.list', {})),
    deps: [client, props.at],
  });
  if (opened !== null) {
    return (
      <ClientRecord
        key={opened}
        client={client}
        grantKey={props.grantKey}
        recordId={opened}
        onBack={() => {
          setOpened(null);
          reload();
        }}
      />
    );
  }
  return (
    <div className="clbook">
      <AddClient client={client} onAdded={reload} />
      <RecordState state={state} subject="clients" onRetry={reload} keep>
        {(listed) => (
          <>
            {props.at === undefined || !own ? null : (
              <OpenedClient
                key={props.at}
                clients={listed.clients}
                clientId={props.at}
                onOpen={setOpened}
              />
            )}
            <Book clients={listed.clients} onOpen={setOpened} />
          </>
        )}
      </RecordState>
    </div>
  );
}
