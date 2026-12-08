// SPDX-License-Identifier: AGPL-3.0-only
//
// C39-T: an administrator's invitation, created or resent, asks
// `access:manage` on the whole business as well as the declared
// `access:share` (`invitations.ts`). It is asked in the act, and again after
// the act's last wait (`lastCheck`, which the envelope asks at commit), so a
// grant that runs out while the act waits on its limiter or the audit chain
// refuses it, `SCOPE_NOT_GRANTED`, writing nothing.

import { checkAuthority, subjectsOf, type TenantQuery } from '../../../core-records/src/index.ts';
import type { CommandContext } from './context.ts';
import { refused, type Applied, type HandlerOutcome } from './outcome.ts';
import { refuseCommand, type CommandRefusal } from './refusal.ts';

/** The role an administrator's invitation names: it asks `access:manage` too. */
export const ADMIN_ROLE = 'admin';

/** The refusal, unless the caller holds `access:manage` on the whole business now. */
async function manageLost(
  tx: TenantQuery,
  context: CommandContext,
): Promise<CommandRefusal | undefined> {
  const held = await checkAuthority(tx, subjectsOf(context.session), {
    collection: 'access',
    action: 'manage',
    scope: { kind: 'business', id: null },
  });
  if (held.ok) return undefined;
  return refuseCommand(
    'SCOPE_NOT_GRANTED',
    ['role'],
    ['Only a person with access:manage on the whole business invites an administrator.'],
  );
}

/** Refused unless the caller holds `access:manage` on the whole business. */
export async function notManager(
  tx: TenantQuery,
  context: CommandContext,
): Promise<HandlerOutcome | undefined> {
  const lost = await manageLost(tx, context);
  return lost === undefined ? undefined : refused(lost);
}

/**
 * An administrator's act, applied: `access:manage` is asked again after its last wait (the
 * limiter, the audit chain), as the declared `access:share` is.
 */
export const managedToTheEnd = (
  tx: TenantQuery,
  context: CommandContext,
  role: string,
  done: Applied,
): Applied =>
  role === ADMIN_ROLE ? { ...done, lastCheck: async () => await manageLost(tx, context) } : done;
