// SPDX-License-Identifier: AGPL-3.0-only
import { useMemo, useState, type ReactElement } from 'react';
import { BoardMachine, Button } from '@launchastro/ui';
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
}

export function ClientsBoard(props: ClientsBoardProps): ReactElement {
  return <BoardOf key={props.grantKey} {...props} />;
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
  return (
    <section className="clientboard" data-client-board="">
      <div className="clientboard__toolbar">
        <div ref={setBar} className="clientboard__commands" />
        <div className="clientboard__tabs">
          <Button
            onClick={() => {
              setAdding((open) => !open);
            }}
            aria-expanded={adding}
          >
            New client
          </Button>
        </div>
      </div>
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
        {(answer) => <ClientTable bar={bar} rows={answer.clients} openClient={props.openClient} />}
      </RecordState>
    </section>
  );
}

function ClientTable(props: {
  readonly bar: HTMLElement | null;
  readonly rows: readonly ClientBoardRow[];
  readonly openClient: ClientsBoardProps['openClient'];
}): ReactElement {
  const rows = useMemo(() => props.rows.filter((row) => !isLead(row)), [props.rows]);
  const facets = useMemo(() => clientFacets(rows), [rows]);
  return (
    <BoardMachine
      bar={props.bar}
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
