// SPDX-License-Identifier: AGPL-3.0-only
import {
  cannotCreateClientTag,
  checkAuthority,
  subjectsOf,
  type Session,
  type TenantQuery,
} from '../../../core-records/src/index.ts';
import type { CommandRefusal } from './refusal.ts';

/** Re-read after locks and at commit. A standing credential is never a person here. */
export async function clientTagManagementLost(
  tx: TenantQuery,
  session: Session,
): Promise<CommandRefusal | undefined> {
  if (session.credentialScope !== undefined) return cannotCreateClientTag();
  const held = await checkAuthority(tx, subjectsOf(session), {
    collection: 'record',
    action: 'write',
    scope: { kind: 'business', id: null },
  });
  return held.ok ? undefined : cannotCreateClientTag();
}
