// SPDX-License-Identifier: AGPL-3.0-only
import type { ComponentProps } from 'react';
import type { ClientsRoute } from '../screens/clients/ClientsRoute.tsx';
import { clientScreen } from './load.tsx';

export function ClientsPage(props: ComponentProps<typeof ClientsRoute>) {
  return clientScreen((screens) => <screens.ClientsRoute {...props} />);
}
