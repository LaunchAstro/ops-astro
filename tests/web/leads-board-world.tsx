// SPDX-License-Identifier: AGPL-3.0-only
// A route walk against the real API. Every client name is made up.
import { useState, type ReactElement } from 'react';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { pathTo } from '../../apps/web/src/routes.ts';
import { SCREENS } from '../../apps/web/src/screen-registry.tsx';
import { harness } from '../authority/c32-clients-world.ts';

export interface LeadCall {
  readonly path: string;
  readonly body: Readonly<Record<string, unknown>>;
}

export function leadBoardApi() {
  const calls: LeadCall[] = [];
  const client = new OperationsClient({
    origin: 'http://api.test',
    businessKey: 'alpha',
    signedIn: true,
    fetch: async (input, init) => {
      const path = new URL(String(input)).pathname;
      const body = JSON.parse(String(init?.body ?? '{}')) as LeadCall['body'];
      calls.push({ path, body });
      const headers = new Headers(init?.headers);
      headers.set('authorization', `Bearer ${harness.world.ada.token}`);
      return await harness.world.api.fetch(new Request(String(input), { ...init, headers }));
    },
  });
  return { client, calls };
}

/** The section tab row's Clients and Leads, which the frame draws and this walk mounts without. */
function SectionTabs({ navigate }: { readonly navigate: (path: string) => void }): ReactElement {
  return (
    <nav aria-label="Clients">
      <button
        type="button"
        id="clients-tab-clients"
        onClick={() => navigate(pathTo('agency:clients'))}
      >
        Clients
      </button>
      <button type="button" id="clients-tab-leads" onClick={() => navigate(pathTo('agency:leads'))}>
        Leads
      </button>
    </nav>
  );
}

/** The screen registry's real page/card fallback, with the address changed by its own links. */
export function LeadBoardWalk({ client }: { readonly client: OperationsClient }): ReactElement {
  const [address, navigate] = useState('/clients/leads/');
  return (
    <>
      <SectionTabs navigate={navigate} />
      {SCREENS['agency:clients']({
        client,
        grantKey: 'alpha:ada',
        params: {},
        notice: null,
        storage: null,
        address,
        navigate,
      })}
    </>
  );
}

/** The page stays mounted while its row opens the registered Clients card beside it. */
export function LeadBoardDockWalk({ client }: { readonly client: OperationsClient }): ReactElement {
  const [address, navigate] = useState('/clients/leads/');
  const [panel, open] = useState<string | null>(null);
  const common = { client, grantKey: 'alpha:ada', params: {}, notice: null, storage: null };
  return (
    <>
      <SectionTabs navigate={navigate} />
      <div data-lead-board-walk="">
        {SCREENS['agency:clients']({
          ...common,
          address,
          navigate,
          openPanel: (_id, _beside, place) => {
            open(place);
            return true;
          },
        })}
      </div>
      {panel === null
        ? null
        : SCREENS['agency:clients']({
            ...common,
            address: panel,
            inPanel: true,
            navigate: () => {
              open(null);
            },
          })}
    </>
  );
}
