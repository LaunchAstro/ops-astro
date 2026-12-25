// SPDX-License-Identifier: AGPL-3.0-only
//
// What an accepted invitation seats and owes (`invitation-accept.ts`, moved
// out for its line cap): a team invitation's membership, or a client's login,
// then the login owed to the provider and the accept and the login audited.
//
// A client's invitation (`client-login.ts`) at its accept: its client's row
// is locked after the address and before the invitation's, as the client's
// acts take it; under that lock the client must not be archived, and the
// person must still be a live contact of it, never a member, with no active
// acting identity and no login here that has not ended (judged before the
// seat, which writes them), whose card still carries the invited address. Its seat is no membership but
// two root grants at that client's party scope, `questionnaire:read` and
// `questionnaire:write`, not delegable, given by the inviter, on which the
// person stands as an external party (R4). The inviter's `access:share` is
// asked at that client.

import { payloadDigest } from '../../../core-digest/src/index.ts';
import type { Scope, TenantQuery } from '../../../core-records/src/index.ts';
import { issueGrant } from '../../../core-records/src/authority/index.ts';
import { contactAddress } from './client-login-rows.ts';
import { writeAuditEvent } from './audit.ts';
import { workerActor } from './conversation-lifecycle.ts';

export const ACCEPT_OPERATION = 'invitation.accept';
export const LOGIN_CREATE_OPERATION = 'login.create';

/** The two keys a client's login holds at its client, and nothing else. */
const CLIENT_KEYS = [
  { collection: 'questionnaire', action: 'read' },
  { collection: 'questionnaire', action: 'write' },
] as const;

/** A client's invitation's client row, locked; nothing for a team invitation. */
export async function lockInvitationClient(
  tx: TenantQuery,
  clientId: string | null,
): Promise<void> {
  if (clientId === null) return;
  await tx.query('select id from clients where business_id = $1 and id = $2 for update', [
    tx.businessId,
    clientId,
  ]);
}

/** Where the inviter's key is asked: a client's invitation's `access:share` at its client. */
export const shareScope = (clientId: string | null, action: 'share' | 'manage'): Scope =>
  clientId === null || action === 'manage'
    ? { kind: 'business', id: null }
    : { kind: 'party', id: clientId };

/**
 * What the invitation seats: a team membership, or a client login's two keys at its client.
 * `false` when the inviter's key lapsed while the seat waited, so the accept is refused whole.
 */
export async function seatAs(
  tx: TenantQuery,
  held: {
    readonly personId: string;
    readonly roleKey: string;
    readonly clientId: string | null;
    readonly inviter: string;
  },
): Promise<boolean> {
  const { personId, clientId } = held;
  if (clientId === null) {
    await tx.query(
      `insert into memberships (business_id, id, person_id, role_key, active)
       values ($1, gen_random_uuid(), $2, $3, true)`,
      [tx.businessId, personId, held.roleKey],
    );
    return true;
  }
  for (const key of CLIENT_KEYS) {
    // eslint-disable-next-line no-await-in-loop -- two grants, in order, in one transaction
    const issued = await issueGrant(tx, [], {
      subject: { kind: 'person', id: personId },
      scope: { kind: 'party', id: clientId },
      ...key,
      canDelegate: false,
      mayPermitDelegation: false,
      parentGrantId: null,
      grantedByActorId: held.inviter,
    });
    if (!issued.ok) return false;
  }
  return true;
}

/**
 * Under the client's lock: the client is live, and the person is still a live contact of it
 * whose card still carries the invited address (a corrected card ends what the old address may
 * do). The person's row is locked first, after the client's as the contact writers take it, so
 * a second client's accept of the same person waits here and then finds them seated.
 */
export async function clientStands(
  tx: TenantQuery,
  clientId: string | null,
  personId: string,
  address: string,
): Promise<boolean> {
  if (clientId === null) return true;
  await tx.query('select id from people where business_id = $1 and id = $2 for no key update', [
    tx.businessId,
    personId,
  ]);
  const [client] = await tx.query<{ live: boolean }>(
    'select archived_at is null as live from clients where business_id = $1 and id = $2',
    [tx.businessId, clientId],
  );
  return client?.live === true && (await contactAddress(tx, clientId, personId)) === address;
}

/** Owe the new login to the provider and audit the accept and the login. */
export async function oweAndAudit(
  tx: TenantQuery,
  found: { readonly invitation: string },
  held: { readonly personId: string },
  loginId: string,
): Promise<void> {
  const { businessId } = tx;
  await tx.query(
    `insert into login_provisions (business_id, id, invitation_id, login_id)
     values ($1, gen_random_uuid(), $2, $3)`,
    [businessId, found.invitation, loginId],
  );
  const worker = await workerActor(tx);
  await writeAuditEvent(tx, {
    actorId: worker,
    command: ACCEPT_OPERATION,
    operationId: `${ACCEPT_OPERATION}:${found.invitation}`,
    outcome: 'applied',
    subjectRecordId: found.invitation,
    payloadDigest: payloadDigest({ invitationId: found.invitation }),
  });
  await writeAuditEvent(tx, {
    actorId: worker,
    command: LOGIN_CREATE_OPERATION,
    operationId: `${LOGIN_CREATE_OPERATION}:${loginId}`,
    outcome: 'applied',
    subjectRecordId: loginId,
    payloadDigest: payloadDigest({ loginId, personId: held.personId }),
  });
}
