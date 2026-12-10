// SPDX-License-Identifier: AGPL-3.0-only
import type { ReactElement } from 'react';
import type { OperationsClient } from '../../operations/client.ts';

export interface LeadRow {
  readonly clientId: string;
  readonly name: string;
  readonly industry: string | null;
  readonly lifecycle: string | null;
  readonly mainContact: string | null;
  readonly createdAt: string;
}

export interface LeadsProps {
  readonly rows: readonly LeadRow[];
  readonly client: OperationsClient;
  readonly grantKey: string;
  readonly onOpen: (clientId: string) => void;
  readonly onCreated: (clientId: string) => void;
}

export function Leads(_props: LeadsProps): ReactElement {
  return <div />;
}
