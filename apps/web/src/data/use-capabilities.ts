// SPDX-License-Identifier: AGPL-3.0-only
import type { CapabilitiesResult } from '../../../../packages/core-wire/src/index.ts';
import type { OperationsClient } from '../operations/client.ts';
import { hubOf } from './live.ts';
import { tabRollupFloor, type RollupFloor } from './rollup-floor.ts';
import { useRead } from './use-read.ts';

/** Session controls follow the caller's private account channel. */
export function useCapabilities(
  client: OperationsClient,
  grantKey: string,
  rollup: RollupFloor = tabRollupFloor(),
) {
  return useRead<CapabilitiesResult>({
    grantKey,
    run: () => client.read<CapabilitiesResult>('session.capabilities', {}),
    deps: [client],
    live: { hub: hubOf(client), floor: false, topic: () => 'account' },
    rollup,
  });
}
