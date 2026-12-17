// SPDX-License-Identifier: AGPL-3.0-only
import { useMemo, useState, type ReactElement } from 'react';
import { createPortal } from 'react-dom';
import { BoardMachine, Button, usePageToolbar } from '@launchastro/ui';
import type {
  ClientBoardResult,
  ClientBoardRow,
} from '../../../../../packages/core-wire/src/index.ts';
import type { OperationsClient } from '../../operations/client.ts';
import { useRead } from '../../data/use-read.ts';
import { tabRollupFloor } from '../../data/rollup-floor.ts';
import { RecordState } from '../../views/record-state.tsx';
import { AddClient } from './add-client.tsx';
import { CLIENT_COLUMNS, clientCell, clientFacets, clientWords, isLead } from './board-model.tsx';
import './client-board.css';

export interface ClientsBoardProps {
  readonly client: OperationsClient;
  readonly grantKey: string;
  readonly openClient: (clientId: string, beside?: boolean) => void;
  /** Another tab is showing: the page's title row is left to it. */
  readonly hidden?: boolean;
}

export function ClientsBoard(props: ClientsBoardProps): ReactElement {
  return <BoardOf key={props.grantKey} {...props} />;
}

function NewClient(props: { readonly adding: boolean; readonly onToggle: () => void }) {
  return (
    <div className="clientboard__tabs">
      <Button onClick={props.onToggle} aria-expanded={props.adding}>
        New client
      </Button>
    </div>
  );
}

/** New client in the page's title row while showing, else a row of its own holding the board's bar. */
function OwnToolbar(props: {
  readonly page: HTMLElement | null;
  readonly hidden: boolean;
  readonly setBar: (bar: HTMLDivElement | null) => void;
  readonly children: ReactElement;
}): ReactElement | null {
  if (props.page !== null) return props.hidden ? null : createPortal(props.children, props.page);
  return (
    <div className="clientboard__toolbar">
      <div ref={props.setBar} className="clientboard__commands" />
      {props.children}
    </div>
  );
}

function BoardOf(props: ClientsBoardProps): ReactElement {
  const [adding, setAdding] = useState(false);
  const [bar, setBar] = useState<HTMLDivElement | null>(null);
  const { state, reload } = useRead<ClientBoardResult>({
    grantKey: props.grantKey,
    run: async () => await props.client.read<ClientBoardResult>('client.board', {}),
    deps: [props.client],
    rollup: tabRollupFloor(),
  });
  // Search, filters and New client sit in the page's title row, as on Tasks, else in their own row.
  const page = usePageToolbar();
  const hidden = props.hidden === true;
  const newClient = (
    <NewClient
      adding={adding}
      onToggle={() => {
        setAdding((open) => !open);
      }}
    />
  );
  return (
    <section className="clientboard" data-client-board="">
      <OwnToolbar page={page} hidden={hidden} setBar={setBar}>
        {newClient}
      </OwnToolbar>
      {adding ? (
        <AddClient
          client={props.client}
          onAdded={reload}
          onCreated={(id) => {
            setAdding(false);
            props.openClient(id);
          }}
          submitLabel="Create client"
        />
      ) : null}
      <RecordState state={state} subject="clients" onRetry={reload} keep>
        {(answer) => (
          <ClientTable
            bar={page ?? bar}
            hidden={page !== null && hidden}
            rows={answer.clients}
            openClient={props.openClient}
          />
        )}
      </RecordState>
    </section>
  );
}

function ClientTable(props: {
  readonly bar: HTMLElement | null;
  readonly hidden: boolean;
  readonly rows: readonly ClientBoardRow[];
  readonly openClient: ClientsBoardProps['openClient'];
}): ReactElement {
  const rows = useMemo(() => props.rows.filter((row) => !isLead(row)), [props.rows]);
  const facets = useMemo(() => clientFacets(rows), [rows]);
  return (
    <BoardMachine
      bar={props.bar}
      hidden={props.hidden}
      rows={rows}
      withheld={0}
      columns={CLIENT_COLUMNS}
      facets={facets}
      rowKey={(row) => row.clientId}
      name={(row) => row.name}
      noun="client"
      hay={clientWords}
      cell={clientCell}
      onActivate={(row, beside) => {
        props.openClient(row.clientId, beside);
      }}
      empty={{ title: 'No client matches that.', description: 'Drop a filter to widen the book.' }}
      nothing={
        <p className="clientboard__empty">
          Your book has no clients yet. Add a client to get started.
        </p>
      }
    />
  );
}
