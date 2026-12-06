// SPDX-License-Identifier: AGPL-3.0-only
//
// `credential.revoke` at the door (#1837, S2561-2). Its declared key is
// `credential:write`, the key that issues a credential and revokes the
// caller's own. A manager revokes any person's from Settings ▸ Access whether
// they hold that key or not, so a revocation refused `credential:write` is
// asked again as business-wide `access:manage`. The handler judges the row
// under its lock (`revokeCredential`): another person's asks `access:manage`
// there again, so the door admits nothing the handler would not.

import { checkAuthority, subjectsOf } from '../../../core-records/src/index.ts';
import type { Session, TenantQuery } from '../../../core-records/src/index.ts';
import type { CommandDeclaration } from '../../../core-wire/src/index.ts';

/** Whether a refused `credential.revoke` is admitted as a business-wide manager's. */
export async function revokesAsManager(
  tx: TenantQuery,
  session: Session,
  declaration: CommandDeclaration,
): Promise<boolean> {
  if (declaration.name !== 'credential.revoke') return false;
  const manage = await checkAuthority(tx, subjectsOf(session), {
    collection: 'access',
    action: 'manage',
    scope: { kind: 'business', id: null },
  });
  return manage.ok;
}
