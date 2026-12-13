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

/** The route keeps the page tabs, the opened-client book and explicit card addresses distinct. */
export function ClientsRoute(props: ClientsRouteProps): ReactElement {
  const at = clientNamedIn(props.address);
  const query = props.address?.split('#')[0]?.split('?')[1];
  if (at !== undefined && new URLSearchParams(query).get('view') === 'card')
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
  if (props.inPanel === true || at !== undefined)
    return <ClientsScreen client={props.client} grantKey={props.grantKey} at={at} />;
  return (
    <ClientPages
      client={props.client}
      grantKey={props.grantKey}
      navigate={props.navigate}
      {...(props.address === undefined ? {} : { address: props.address })}
      openClient={(clientId, beside = false) => {
        const place = `/clients/?${new URLSearchParams({ client: clientId, view: 'card' }).toString()}`;
        if (props.openPanel?.('clients', beside, place) !== true) props.navigate(place);
      }}
    />
  );
}
