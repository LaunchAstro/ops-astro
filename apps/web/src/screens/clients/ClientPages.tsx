// SPDX-License-Identifier: AGPL-3.0-only
import { useState, type ReactElement } from 'react';
import { pathTo } from '../../routes.ts';
import { ClientsBoard, type ClientsBoardProps } from './ClientsBoard.tsx';
import { LeadsBoard } from './LeadsBoard.tsx';

interface ClientPagesProps extends ClientsBoardProps {
  readonly address?: string;
}

/** Leads has its own address; the old `/clients/#leads` still opens it. */
const tabIn = (address: string | undefined): 'clients' | 'leads' => {
  const url = new URL(address ?? '', 'http://here');
  return url.pathname === pathTo('agency:leads') || url.hash === '#leads' ? 'leads' : 'clients';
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
  const tab = tabIn(props.address);
  const [leadsOpened, setLeadsOpened] = useState(tab === 'leads');
  if (tab === 'leads' && !leadsOpened) setLeadsOpened(true);
  return (
    <div className="stack">
      <div hidden={tab !== 'clients'}>
        <ClientsBoard {...props} hidden={tab !== 'clients'} />
      </div>
      <div hidden={tab !== 'leads'}>
        {leadsOpened ? <LeadsBoard {...props} hidden={tab !== 'leads'} /> : null}
      </div>
    </div>
  );
}
