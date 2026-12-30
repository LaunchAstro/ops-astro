// SPDX-License-Identifier: AGPL-3.0-only
import { useState, type ReactElement } from 'react';
import { matchRoute } from '../../routes.ts';
import type { ClientBoardResult } from '../../../../../packages/core-wire/src/index.ts';
import { hubOf } from '../../data/live.ts';
import { tabRollupFloor } from '../../data/rollup-floor.ts';
import { useRead } from '../../data/use-read.ts';
import type { CallResult } from '../../operations/client.ts';
import { ClientsBoard, type ClientsBoardProps } from './ClientsBoard.tsx';
import { LeadsBoard } from './LeadsBoard.tsx';

function boardOrUnavailable(answer: CallResult<ClientBoardResult>): CallResult<ClientBoardResult> {
  if (!('ok' in answer) || Array.isArray(answer.value.clients)) return answer;
  return {
    unavailable: true,
    because: 'The API answered with something this screen could not read.',
  };
}

interface ClientPagesProps extends Omit<ClientsBoardProps, 'board' | 'hidden'> {
  readonly address?: string;
}

/** Leads has its own address, with or without its last slash; the old `/clients/#leads` still opens it. */
const tabIn = (address: string | undefined): 'clients' | 'leads' => {
  const url = new URL(address ?? '', 'http://here');
  return matchRoute(url.pathname)?.id === 'agency:leads' || url.hash === '#leads'
    ? 'leads'
    : 'clients';
};

export function ClientPages(props: ClientPagesProps): ReactElement {
  return <PagesOf key={props.grantKey} {...props} />;
}

/**
 * Clients and Leads are the section's own tabs, so the page draws no tab row of
 * its own. Both stay mounted once opened, so a client still being created
 * lands while Leads shows; only the one showing fills the page's title row.
 */
function PagesOf(props: ClientPagesProps): ReactElement {
  // Both tabs filter the same answer. Follow it once, after the first successful read.
  const board = useRead<ClientBoardResult>({
    grantKey: props.grantKey,
    run: async () =>
      boardOrUnavailable(await props.client.read<ClientBoardResult>('client.board', {})),
    deps: [props.client],
    live: { hub: hubOf(props.client), topic: () => 'clients', floor: false },
    rollup: tabRollupFloor(),
  });
  const tab = tabIn(props.address);
  const [leadsOpened, setLeadsOpened] = useState(tab === 'leads');
  if (tab === 'leads' && !leadsOpened) setLeadsOpened(true);
  return (
    <div className="stack">
      <div hidden={tab !== 'clients'}>
        <ClientsBoard {...props} board={board} hidden={tab !== 'clients'} />
      </div>
      <div hidden={tab !== 'leads'}>
        {leadsOpened ? <LeadsBoard {...props} board={board} hidden={tab !== 'leads'} /> : null}
      </div>
    </div>
  );
}
