// SPDX-License-Identifier: AGPL-3.0-only
import type { TenantQuery } from '../tenancy/database.ts';
import { clientOf } from './voice-records.ts';

export async function lockHandoffClient(tx: TenantQuery, clientId: string): Promise<boolean> {
  return (await clientOf(tx, clientId, true)) !== undefined;
}
