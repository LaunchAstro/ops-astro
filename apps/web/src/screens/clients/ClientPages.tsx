// SPDX-License-Identifier: AGPL-3.0-only
import { useState, type ReactElement } from 'react';
import { TabPanel } from '@launchastro/ui';
import { ProjectsTabs } from '../projects/ProjectsTabs.tsx';
import { ClientsBoard, type ClientsBoardProps } from './ClientsBoard.tsx';
import { LeadsBoard } from './LeadsBoard.tsx';

const TABS = [
  { id: 'clients', label: 'Clients', href: '/clients/' },
  { id: 'leads', label: 'Leads', href: '/clients/#leads' },
] as const;

interface ClientPagesProps extends ClientsBoardProps {
  readonly address?: string;
  readonly navigate: (path: string) => void;
}

export function ClientPages(props: ClientPagesProps): ReactElement {
  return <PagesOf key={props.grantKey} {...props} />;
}

function PagesOf(props: ClientPagesProps): ReactElement {
  const tab = new URL(props.address ?? '', 'http://here').hash === '#leads' ? 'leads' : 'clients';
  const [leadsOpened, setLeadsOpened] = useState(tab === 'leads');
  if (tab === 'leads' && !leadsOpened) setLeadsOpened(true);
  return (
    <div className="stack">
      <ProjectsTabs
        label="Clients"
        name="clients"
        tabs={TABS}
        selected={tab}
        onSelect={(id) => {
          props.navigate(id === 'leads' ? '/clients/#leads' : '/clients/');
        }}
      />
      <TabPanel name="clients" tab="clients" selected={tab}>
        <ClientsBoard {...props} />
      </TabPanel>
      <TabPanel name="clients" tab="leads" selected={tab}>
        {leadsOpened ? <LeadsBoard {...props} /> : null}
      </TabPanel>
    </div>
  );
}
