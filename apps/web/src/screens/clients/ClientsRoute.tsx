// SPDX-License-Identifier: AGPL-3.0-only
import type { ReactElement } from 'react';
import type { OperationsClient } from '../../operations/client.ts';
import type { PanelId } from '../../panels.ts';
import { clientNamedIn } from '../../client-address.ts';
import { ClientsScreen } from '../Clients.tsx';
import { ClientRecord } from './ClientRecord.tsx';
import { ClientPages } from './ClientPages.tsx';

interface ClientsRouteProps {
  readonly client: OperationsClient;
  readonly grantKey: string;
  readonly navigate: (path: string) => void;
  readonly address?: string;
  readonly inPanel?: boolean;
  readonly openPanel?: (id: PanelId, beside: boolean, place: string) => boolean;
}

/** The route hosts the board on the page and the book or selected card in the dock. */
export function ClientsRoute(props: ClientsRouteProps): ReactElement {
  const at = clientNamedIn(props.address);
  if (at !== undefined)
    return (
      <ClientRecord
        key={`${props.grantKey}:${at}`}
        client={props.client}
        grantKey={props.grantKey}
        recordId={at}
        onBack={() => {
          props.navigate('/clients/');
        }}
      />
    );
  if (props.inPanel === true)
    return <ClientsScreen client={props.client} grantKey={props.grantKey} />;
  return (
    <ClientPages
      client={props.client}
      grantKey={props.grantKey}
      navigate={props.navigate}
      {...(props.address === undefined ? {} : { address: props.address })}
      openClient={(clientId, beside = false) => {
        const place = `/clients/?${new URLSearchParams({ client: clientId }).toString()}`;
        if (props.openPanel?.('clients', beside, place) !== true) props.navigate(place);
      }}
    />
  );
}
