// SPDX-License-Identifier: AGPL-3.0-only
// #3660 (owner decision Q77): who is timing what now, for owners and admins. Scaffold.
import type { ReactElement } from 'react';
import type { OperationsClient } from '../../operations/client.ts';

export function TeamTiming(_props: {
  readonly client: OperationsClient;
  readonly grantKey: string;
}): ReactElement | null {
  return null;
}
