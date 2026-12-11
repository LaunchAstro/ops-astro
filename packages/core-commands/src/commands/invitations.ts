// SPDX-License-Identifier: AGPL-3.0-only
//
// C39-T: a team invitation's three acts, each a person's under `access:share`
// on the whole business (the permission key catalogue; the envelope asks it
// and audits the act in the same transaction). No agent reaches any of them.
//
// - `invitation.create` names a person, their address and a role. It writes a
//   new enduring person and the invitation, pending for the lifetime below.
// - `invitation.resend` moves a pending invitation's expiry on by a lifetime.
// - `invitation.revoke` ends a pending invitation.
//
// An administrator's invitation, created or resent, also asks `access:manage`
// on the whole business: an administrator manages access, so only a person
// who already may can make one, and `access:share` alone is refused
// `SCOPE_NOT_GRANTED`, writing nothing. A revoke asks `access:share` only.
//
// Each create and resend is one act the send may answer with one email
// (`core-custody/src/broker-invitation.ts`): the send counts these acts from
// the audit chain, so nothing here sends and nothing here holds a token.
//
// **Rate limits** (SP-14, `invitation-limit.ts`): per address and per person
// in an hour, counted from the audit events: an address its applied acts, a
// person their applied acts and their held-elsewhere refusals. Any other
// refused act is no act. Expiry is the business's worker's
// (`invitation-expiry.ts`).
//
// An address already pending, or confirmed on a member or a login of this
// business, is refused: the inviter can see the team, so it tells them nothing.
//
// **One email, one login** (#1999 D3, `login-address.ts`): a create or a
// resend takes the address's lock first in its own work and, last, refuses an
// address another business holds with `LOGIN_HELD_ELSEWHERE`, writing and
// extending nothing, and keeping its address and limit locks to commit so the
// person's limit counts it. The caller's own input is judged before any other business is
// asked. An administrator's create or resend asks
// `access:manage` again after the act's last wait (`lastCheck`).
//
// **One lock order** across addresses: the address's lock, then the limits'
// (`invitation-limit.ts`), then invitation rows. A resend reads its invitation
// unlocked to learn the address, and locks and judges the row after the
// limits; a revoke takes no limit.

import { isUuid, type TenantQuery } from '../../../core-records/src/index.ts';
import type { CommandContext } from './context.ts';
import type { CommandRequest } from './requests.ts';
import { refuseCommand, refuseNotFound } from './refusal.ts';
import { applied, refused, type HandlerOutcome } from './outcome.ts';
import { expireDue } from './invitation-expiry.ts';
import { ADMIN_ROLE, managedToTheEnd, notManager } from './invitation-manage.ts';
import { heldElsewhere, lockLoginAddress } from './login-address.ts';
import { checksAfterRoom, heldElsewhereCounted, overLimit } from './invitation-limit.ts';
import { renewPasswordLink } from '../../../core-custody/src/index.ts';

export { INVITATION_LIMITS } from './invitation-limit.ts';

/** How long an invitation, and the link each send mints, stays good. */
export const INVITATION_LIFETIME_DAYS = 7;

/** The roles a team invitation may name. An owner is never invited. */
const ROLES: ReadonlySet<string> = new Set(['member', 'admin']);
const NAME_MAX = 200;
const ADDRESS_MAX = 254;
const ADDRESS = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;

type Act = CommandRequest & {
  readonly command: 'invitation.create' | 'invitation.resend' | 'invitation.revoke';
};

const invalid = (name: string, fix: string): HandlerOutcome =>
  refused(refuseCommand('FIELD_VALUE_INVALID', [name], [fix]));

const taken = (): HandlerOutcome =>
  refused(
    refuseCommand(
      'UNIQUE_VALUE_TAKEN',
      ['email'],
      ['This address already has a pending invitation or a login in this business.'],
    ),
  );

const notPending = (): HandlerOutcome =>
  refused(
    refuseCommand(
      'TRANSITION_NOT_PERMITTED',
      ['state'],
      ['Only a pending invitation is resent or revoked. Invite again instead.'],
    ),
  );

/** Whether `address`, trimmed and lower-cased, is one email address an invitation may name. */
export const validAddress = (address: string): boolean =>
  address.length <= ADDRESS_MAX && ADDRESS.test(address);

/** Pending, or confirmed on a person who is a member now or holds a login here. */
async function addressTaken(tx: TenantQuery, address: string): Promise<boolean> {
  const [row] = await tx.query<{ taken: boolean }>(
    `select exists (select 1 from invitations
                     where business_id = $1 and address = $2 and state = 'pending')
         or exists (select 1 from person_identifiers p
                     where p.business_id = $1 and p.kind = 'email' and p.value = $2
                       and p.review_state = 'confirmed' and p.person_id in (
                         select person_id from memberships where business_id = $1 and active
                         union
                         select person_id from person_logins where business_id = $1 and active)) as taken`,
    [tx.businessId, address],
  );
  return row?.taken === true;
}

async function create(
  tx: TenantQuery,
  context: CommandContext,
  request: Act & { readonly command: 'invitation.create' },
): Promise<HandlerOutcome> {
  const name = request.name.trim();
  const address = request.email.trim().toLowerCase();
  if (name === '' || name.length > NAME_MAX) {
    return invalid('name', `Send the person's name, 1 to ${String(NAME_MAX)} characters.`);
  }
  if (!validAddress(address)) return invalid('email', 'Send one email address.');
  if (!ROLES.has(request.role)) return invalid('role', 'Send member or admin.');
  await lockLoginAddress(tx, address);
  const unmanaged = request.role === ADMIN_ROLE ? await notManager(tx, context) : undefined;
  if (unmanaged !== undefined) return unmanaged;
  const limit = await overLimit(tx, address, context.session.actorId);
  if (limit !== undefined) return limit;
  await checksAfterRoom(tx);
  // A pending invitation whose lifetime has passed is expired first, by the worker.
  await expireDue(tx, address);
  if (await addressTaken(tx, address)) return taken();
  if (await heldElsewhere(tx, address)) return await heldElsewhereCounted(tx);
  const [made] = await tx.query<{ id: string }>(
    `with person as (
       insert into people (business_id, id, display_name)
       values ($1, gen_random_uuid(), $2) returning id)
     insert into invitations
       (business_id, id, person_id, role_key, address, expires_at, created_by_actor_id)
     select $1, gen_random_uuid(), person.id, $3, $4,
            now() + make_interval(days => $5::int), $6
       from person
     returning id`,
    [tx.businessId, name, request.role, address, INVITATION_LIFETIME_DAYS, context.session.actorId],
  );
  const id = made?.id ?? '';
  return managedToTheEnd(
    tx,
    context,
    request.role,
    applied(id, 1, { invitationId: id, state: 'pending' }),
  );
}

interface Pending {
  readonly id: string;
  readonly address: string;
  readonly role_key: string;
  readonly state: string;
  readonly live: boolean;
}

/**
 * Whether the invitation is live now, on the clock: an act that waited for a lock is judged when
 * it got it, not when its transaction or the lock statement began.
 */
async function liveNow(tx: TenantQuery, id: string): Promise<boolean> {
  const [now] = await tx.query<{ live: boolean }>(
    `select expires_at > clock_timestamp() as live from invitations
      where business_id = $1 and id = $2`,
    [tx.businessId, id],
  );
  return now?.live === true;
}

/**
 * The team invitation, unlocked or locked (`lock`); another business's, a client's and an unissued
 * id are one answer. Whether it is live is read on the clock by a second statement, after the
 * row's lock when locked.
 */
async function invitation(
  tx: TenantQuery,
  id: string,
  lock: boolean,
): Promise<Pending | undefined> {
  if (!isUuid(id)) return undefined;
  const [row] = await tx.query<Omit<Pending, 'live'>>(
    `select id, address, role_key, state from invitations
      where business_id = $1 and id = $2 and client_id is null ${lock ? 'for update' : ''}`,
    [tx.businessId, id],
  );
  if (row === undefined) return undefined;
  return { ...row, live: await liveNow(tx, id) };
}

const notFound = (): HandlerOutcome => refused(refuseNotFound(['invitationId']));

/**
 * A resend extends a hold on the address, in the one lock order: the address's lock, then the
 * limits', then the row's. It reads the invitation unlocked to learn its address (set once, by the
 * create, and never changed) and to refuse early, then judges it again with the row locked, since
 * any lock before it may have been waited on.
 */
async function resend(
  tx: TenantQuery,
  context: CommandContext,
  id: string,
): Promise<HandlerOutcome> {
  const seen = await invitation(tx, id, false);
  if (seen === undefined) return notFound();
  await lockLoginAddress(tx, seen.address);
  // Judged after the address's lock: a resend queued behind another sees its extension.
  if (seen.state !== 'accepted' && (seen.state !== 'pending' || !(await liveNow(tx, seen.id))))
    return notPending();
  const unmanaged = seen.role_key === ADMIN_ROLE ? await notManager(tx, context) : undefined;
  if (unmanaged !== undefined) return unmanaged;
  const limit = await overLimit(tx, seen.address, context.session.actorId);
  if (limit !== undefined) return limit;
  await checksAfterRoom(tx);
  const found = await invitation(tx, seen.id, true);
  if (found === undefined) return notFound();
  if (found.state === 'accepted') {
    if (!(await renewPasswordLink(tx, found.id))) return notPending();
    const done = applied(found.id, null, {
      invitationId: found.id,
      state: 'accepted',
      passwordLink: 'owed',
    });
    return managedToTheEnd(tx, context, found.role_key, done);
  }
  if (found.state !== 'pending' || !found.live) return notPending();
  if (await heldElsewhere(tx, found.address)) return await heldElsewhereCounted(tx);
  const [moved] = await tx.query<{ revision: number; state: string }>(
    `update invitations set expires_at = now() + make_interval(days => $3::int),
            revision = revision + 1
      where business_id = $1 and id = $2 returning revision, state`,
    [tx.businessId, found.id, INVITATION_LIFETIME_DAYS],
  );
  const done = applied(found.id, moved?.revision ?? null, {
    invitationId: found.id,
    state: moved?.state,
  });
  return managedToTheEnd(tx, context, found.role_key, done);
}

/** A revoke ends a pending invitation: its row's lock, then its judgement. It takes no limit. */
async function revoke(tx: TenantQuery, id: string): Promise<HandlerOutcome> {
  const found = await invitation(tx, id, true);
  if (found === undefined) return notFound();
  if (found.state !== 'pending') return notPending();
  const [moved] = await tx.query<{ revision: number; state: string }>(
    `update invitations set state = 'revoked', ended_at = now(), revision = revision + 1
      where business_id = $1 and id = $2 returning revision, state`,
    [tx.businessId, found.id],
  );
  return applied(found.id, moved?.revision ?? null, {
    invitationId: found.id,
    state: moved?.state,
  });
}

/** The one handler the three rows name. */
export async function invitationAct(
  tx: TenantQuery,
  context: CommandContext,
  request: Act,
): Promise<HandlerOutcome> {
  if (request.command === 'invitation.create') return await create(tx, context, request);
  if (request.command === 'invitation.resend') {
    return await resend(tx, context, request.invitationId);
  }
  return await revoke(tx, request.invitationId);
}

export { expireInvitations } from './invitation-expiry.ts';
