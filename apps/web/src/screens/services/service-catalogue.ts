// SPDX-License-Identifier: AGPL-3.0-only
//
// The business's services a client's services card picks from (#2703):
// `service.list` for the grant, kept on screen while it is read again, and
// what the card is handed of it (moved out of `ClientServices.tsx` for its
// line cap).

import type {
  RecordServiceView,
  ServiceListResult,
} from '../../../../../packages/core-wire/src/index.ts';
import type { ReadState } from '../../data/authorised-read.ts';
import { useLiveRefresh } from '../../data/live-refresh.ts';
import { useRead } from '../../data/use-read.ts';
import type { CallResult, OperationsClient } from '../../operations/client.ts';

/** The business's services as `service.list` answered, or null while it is read. */
export type ServiceCatalogue = CallResult<{ readonly services: readonly RecordServiceView[] }>;

/** `service.list` for the grant, kept on screen while it is read again. */
export function useServiceCatalogue(
  client: OperationsClient,
  grantKey: string,
): { readonly catalogue: ServiceCatalogue | null; readonly reload: () => void } {
  const { state, reload, refresh } = useRead<ServiceListResult>({
    grantKey,
    run: async () => await client.read<ServiceListResult>('service.list', {}),
    deps: [client],
  });
  useLiveRefresh(client, grantKey, 'services', refresh);
  return { catalogue: catalogueOf(state), reload };
}

function catalogueOf(state: ReadState<ServiceListResult>): ServiceCatalogue | null {
  switch (state.outcome) {
    case 'loading':
      return state.previous === null ? null : { ok: true, value: state.previous };
    case 'denied':
      return state.refusal;
    case 'unavailable':
      return { unavailable: true, because: state.because };
    default:
      return { ok: true, value: state.value };
  }
}
