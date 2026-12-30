// SPDX-License-Identifier: AGPL-3.0-only
//
// THE CLIENTS PANEL (DOCK.md section 2; the dock's `clients`): the client book
// as a list kept beside any page, and the page an address naming a client opens
// (`/clients/?client=`). `/clients/` itself is the board and its Leads tab
// (`clients/ClientsRoute.tsx`, `clients/ClientPages.tsx`).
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
// A row (`clients/book-row.tsx`) has the mockup's three doors. Tasks is the
// board filtered to that client (`/projects/?f=client:"<name>"`, the board's
// Client facet), by the dock's gesture law when the Tasks panel is registered
// (plain solos, shift stacks) and as a link when it is not. The board names a row's client only
// where the reader's grants reach it, as `client.list` does. Docs opens the
// client's own folder. Portal is drawn disabled, with a tooltip naming what
// brings it (R56): the full client view. A press on a client's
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
import type { ClientListResult } from '../../../../packages/core-wire/src/index.ts';
import { hubOf } from '../data/live.ts';
import { useLiveRefresh } from '../data/live-refresh.ts';
import { useRead } from '../data/use-read.ts';
import type { CallResult, OperationsClient } from '../operations/client.ts';
import { RecordState } from '../views/record-state.tsx';
import { AddClient } from './clients/add-client.tsx';
import { ClientRow, countLine, search, type BookClient } from './clients/book-row.tsx';
import { ClientRecord } from './clients/ClientRecord.tsx';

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
  const { state, reload, own, refresh } = useRead<ClientListResult>({
    grantKey: props.grantKey,
    run: async () => listOrUnavailable(await client.read<ClientListResult>('client.list', {})),
    deps: [client, props.at],
    live: { hub: hubOf(client), topic: () => 'board', floor: false },
  });
  useLiveRefresh(client, props.grantKey, 'clients', refresh);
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
