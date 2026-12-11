// SPDX-License-Identifier: AGPL-3.0-only
//
// C39-C: a client's login, its three acts, each a person's under
// `access:share` asked at the client's party scope by the door
// (`client-lookups.ts`). No agent reaches any of them. A client has at most
// one live login or invitation (pending, or accepted with its login not
// ended), so each act names the client alone.
//
// Locks, in the one order every invitation writer takes them: the access lock
// (the door's: shared, or exclusive for the revoke), the address's
// (`login-address.ts`), the client's row, the contact's row (the invite), the
// invitation's row. Everything is judged after the last of them, on the clock.
//
// - `client_login.invite { clientId, contactRecordId }`: the person must be a live
//   contact of that client (never a member, no active acting identity, and
//   no login here that has not ended, as the contacts list shows them) with
//   an address on their card. A person whose earlier login was revoked is
//   invited again this way, under an address no login holds: their old one
//   once the endings loop has let it go. The
//   invitation is bound to the client and that address, lasts the team
//   invitation's lifetime and goes out through the one invitation send.
//   Refused: an archived client (`CLIENT_ARCHIVED`); a client with a live
//   login or invitation (`CLIENT_LOGIN_TAKEN`); an address with a login or a
//   pending invitation anywhere, this business included
//   (`LOGIN_HELD_ELSEWHERE`, the same words whatever held it).
// - `client_login.resend { clientId }`: the pending invitation's lifetime
//   starts again and a new link is owed; the older one dies.
// - `client_login.revoke { clientId }`: a pending invitation ends; an accepted
//   one's login ends as C58 ends a person's access: every grant the person
//   holds and every delegation they gave revoked, their acting identity off,
//   and one access ending per login, which login resolution reads from that
//   commit (`AUTH_ACCESS_ENDED`) and which owes the provider its sessions and
//   login. The mapping stays, so the address stays held, until the endings
//   loop has let it go (`ended-address-release.ts`). A login already
//   ended (the same person's earlier one) is not ended again.

import {
  checkAuthority,
  isUuid,
  subjectsOf,
  type TenantQuery,
} from '../../../core-records/src/index.ts';
import type { CommandContext } from './context.ts';
import type { CommandRequest } from './requests.ts';
import { refuseCommand, refuseNotFound } from './refusal.ts';
import { applied, refused, type HandlerOutcome } from './outcome.ts';
import { endPersonAuthority } from './authority-controls.ts';
import { expireDue } from './invitation-expiry.ts';
import { INVITATION_LIFETIME_DAYS, validAddress } from './invitations.ts';
import { checksAfterRoom, heldElsewhereCounted, overLimit } from './invitation-limit.ts';
import { heldElsewhere, lockLoginAddress } from './login-address.ts';
import {
  clientKnown,
  renewAcceptedClient,
  contactAddress,
  heldHere,
  liveInvitation,
  lockContactRow,
  lockedClient,
} from './client-login-rows.ts';

/** The role a client invitation names: no membership carries it. */
export const CLIENT_ROLE = 'client';

type Act = CommandRequest & {
  readonly command: 'client_login.invite' | 'client_login.resend' | 'client_login.revoke';
};

const HELD = refuseCommand(
  'LOGIN_HELD_ELSEWHERE',
  ['contactRecordId'],
  [
    'This address already has an Ops Astro login or invitation. Put another address on this contact’s card, or give the login to another contact.',
  ],
);
const TAKEN = refuseCommand(
  'CLIENT_LOGIN_TAKEN',
  ['clientId'],
  ['This client already has a login or a pending invitation. Resend it, or end it first.'],
);
const ARCHIVED = refuseCommand(
  'CLIENT_ARCHIVED',
  ['clientId'],
  ['This client is archived. Send client.unarchive to bring it back first.'],
);
const NOTHING_LIVE = refuseCommand(
  'TRANSITION_NOT_PERMITTED',
  ['clientId'],
  ['This client has no pending invitation or login. Give one with client_login.invite.'],
);
const NOT_SHARING = refuseCommand(
  'SCOPE_NOT_GRANTED',
  [],
  ['no live grant covers it', 'ask a holder who may delegate'],
);
const NO_ADDRESS = refuseCommand(
  'FIELD_VALUE_INVALID',
  ['contactRecordId'],
  ['Add one email address to this contact’s card first.'],
);
const CHANGED = refuseCommand(
  'TRANSITION_NOT_PERMITTED',
  ['contactRecordId'],
  ['This contact’s card changed while this was sent. Read it again and retry.'],
);

async function invite(
  tx: TenantQuery,
  context: CommandContext,
  clientId: string,
  personId: unknown,
): Promise<HandlerOutcome> {
  if (typeof personId !== 'string' || !isUuid(personId)) {
    return refused(refuseNotFound(['contactRecordId']));
  }
  const person = personId.toLowerCase();
  // Read unlocked to take the address's lock first, then judged again under the client's.
  const seen = await contactAddress(tx, clientId, person);
  if (seen === undefined) return refused(refuseNotFound(['contactRecordId']));
  if (seen === null || !validAddress(seen)) return refused(NO_ADDRESS);
  await lockLoginAddress(tx, seen);
  const archived = await lockedClient(tx, clientId);
  if (archived === undefined) return refused(refuseNotFound(['clientId']));
  await lockContactRow(tx, person);
  if ((await contactAddress(tx, clientId, person)) !== seen) return refused(CHANGED);
  if (archived) return refused(ARCHIVED);
  const limit = await overLimit(tx, seen, context.session.actorId);
  if (limit !== undefined) return limit;
  await checksAfterRoom(tx);
  // A pending invitation whose lifetime has passed is expired first, by the worker, this
  // address's and the client's own alike, in one statement before any audit event.
  await expireDue(tx, seen, clientId);
  if ((await liveInvitation(tx, clientId, false)) !== undefined) return refused(TAKEN);
  if (await heldHere(tx, seen)) return refused(HELD);
  // Another business's hold counts against the asker's limit, as the team invite's does.
  if (await heldElsewhere(tx, seen)) return await heldElsewhereCounted(tx, HELD);
  const [made] = await tx.query<{ id: string }>(
    `insert into public.invitations
       (business_id, id, person_id, role_key, address, expires_at, created_by_actor_id, client_id)
     values ($1, gen_random_uuid(), $2, $3, $4, now() + make_interval(days => $5::int), $6, $7)
     returning id`,
    [
      tx.businessId,
      person,
      CLIENT_ROLE,
      seen,
      INVITATION_LIFETIME_DAYS,
      context.session.actorId,
      clientId,
    ],
  );
  const id = made?.id ?? '';
  return applied(id, 1, { invitationId: id, clientId, state: 'pending' });
}

async function resend(
  tx: TenantQuery,
  context: CommandContext,
  clientId: string,
): Promise<HandlerOutcome> {
  // An unknown client is unknown before anything is said of its invitation.
  if (!(await clientKnown(tx, clientId))) return refused(refuseNotFound(['clientId']));
  // The address is fixed once written, so it is read unlocked to take its lock first.
  const seen = await liveInvitation(tx, clientId, false);
  if (seen === undefined) return refused(NOTHING_LIVE);
  await lockLoginAddress(tx, seen.address);
  const archived = await lockedClient(tx, clientId);
  if (archived === undefined) return refused(refuseNotFound(['clientId']));
  if (archived) return refused(ARCHIVED);
  // A card corrected since the invite ends what its old address may do: no new link to it.
  if ((await contactAddress(tx, clientId, seen.person_id)) !== seen.address) {
    return refused(CHANGED);
  }
  const limit = await overLimit(tx, seen.address, context.session.actorId);
  if (limit !== undefined) return limit;
  await checksAfterRoom(tx);
  if (seen.state === 'accepted') {
    if (!(await renewAcceptedClient(tx, clientId, seen.id))) return refused(NOTHING_LIVE);
    return applied(seen.id, null, {
      invitationId: seen.id,
      clientId,
      state: 'accepted',
      passwordLink: 'owed',
    });
  }
  const [live] = await tx.query<{ id: string }>(
    `select id from public.invitations
      where business_id = $1 and id = $2 and state = 'pending' and expires_at > clock_timestamp()
      for update`,
    [tx.businessId, seen.id],
  );
  if (live === undefined) return refused(NOTHING_LIVE);
  if (await heldElsewhere(tx, seen.address)) return await heldElsewhereCounted(tx, HELD);
  const [moved] = await tx.query<{ revision: number }>(
    `update public.invitations set expires_at = now() + make_interval(days => $3::int),
            revision = revision + 1
      where business_id = $1 and id = $2 returning revision`,
    [tx.businessId, seen.id, INVITATION_LIFETIME_DAYS],
  );
  return applied(seen.id, moved?.revision ?? null, {
    invitationId: seen.id,
    clientId,
    state: 'pending',
  });
}

/** The login an accepted client invitation made, ended as C58 ends a person's access here. */
async function endLogin(
  tx: TenantQuery,
  context: CommandContext,
  personId: string,
): Promise<{ readonly endingIds: readonly string[]; readonly grantsRevoked: number }> {
  const authority = await endPersonAuthority(tx, personId, context.session.actorId);
  await tx.query(
    `update public.actors set active = false, deactivated_at = now()
      where business_id = $1 and person_id = $2::uuid and kind = 'person' and active`,
    [tx.businessId, personId],
  );
  // Every login of theirs here without an ending, each once, its mapping on or off: one the
  // provider refused as taken is already off, and with no ending it would keep its person out of
  // the contacts. A switched-off mapping counts only while no one else stands on its login.
  const endings = await tx.query<{ id: string }>(
    `insert into public.access_endings (business_id, person_id, login_id, ended_by_actor_id)
     select distinct pl.business_id, pl.person_id, pl.login_id, $3::uuid
       from public.person_logins pl
      where pl.business_id = $1 and pl.person_id = $2::uuid
        and (pl.active
             or (not exists (select 1 from public.person_logins o
                              where o.business_id = pl.business_id and o.login_id = pl.login_id
                                and o.active)
                 and not exists (select 1 from public.actor_logins a
                                  where a.business_id = pl.business_id
                                    and a.login_id = pl.login_id and a.active)))
        and not exists (select 1 from public.access_endings e
                         where e.business_id = pl.business_id and e.login_id = pl.login_id)
     returning id`,
    [tx.businessId, personId, context.session.actorId],
  );
  return { endingIds: endings.map((row) => row.id), grantsRevoked: authority.grantsRevoked };
}

async function revoke(
  tx: TenantQuery,
  context: CommandContext,
  clientId: string,
): Promise<HandlerOutcome> {
  // The door holds the access lock exclusively for this act; its key is asked here under the
  // client's and the invitation's locks, and again at commit, after the audit chain's wait.
  if ((await lockedClient(tx, clientId)) === undefined)
    return refused(refuseNotFound(['clientId']));
  const live = await liveInvitation(tx, clientId, true);
  const asked = await checkAuthority(tx, subjectsOf(context.session), {
    collection: 'access',
    action: 'share',
    scope: { kind: 'party', id: clientId },
  });
  if (!asked.ok) return refused(NOT_SHARING);
  if (live === undefined) return refused(NOTHING_LIVE);
  if (live.state === 'pending') {
    const [ended] = await tx.query<{ revision: number }>(
      `update public.invitations set state = 'revoked', ended_at = now(), revision = revision + 1
        where business_id = $1 and id = $2 returning revision`,
      [tx.businessId, live.id],
    );
    return applied(live.id, ended?.revision ?? null, {
      invitationId: live.id,
      clientId,
      state: 'revoked',
    });
  }
  const ended = await endLogin(tx, context, live.person_id);
  const [stamped] = await tx.query<{ revision: number }>(
    `update public.invitations set login_ended_at = now(), revision = revision + 1
      where business_id = $1 and id = $2 returning revision`,
    [tx.businessId, live.id],
  );
  return applied(live.id, stamped?.revision ?? null, {
    invitationId: live.id,
    clientId,
    state: 'ended',
    ...ended,
  });
}

/** The one handler the three rows name. */
export async function clientLoginAct(
  tx: TenantQuery,
  context: CommandContext,
  request: Act,
): Promise<HandlerOutcome> {
  const { clientId } = request;
  if (typeof clientId !== 'string' || !isUuid(clientId))
    return refused(refuseNotFound(['clientId']));
  const client = clientId.toLowerCase();
  if (request.command === 'client_login.invite') {
    return await invite(tx, context, client, request.contactRecordId);
  }
  if (request.command === 'client_login.resend') return await resend(tx, context, client);
  return await revoke(tx, context, client);
}
