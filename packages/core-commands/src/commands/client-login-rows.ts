// SPDX-License-Identifier: AGPL-3.0-only
//
// The rows a client's login's acts read (`client-login.ts`, split out for its
// line cap): the client's row under its lock, the address on a live contact's
// card, the client's live invitation, and whether this business holds an
// address already.

import { renewPasswordLink } from '../../../core-custody/src/index.ts';
import type { TenantQuery } from '../../../core-records/src/index.ts';
import { BY_HAND, CONTACT_LINK } from '../../../core-records/src/people/contacts.ts';
import { NOT_A_MEMBER } from '../../../core-records/src/people/contact-locks.ts';

/** The client's row, locked; whether it is archived. Undefined when this business has none. */
/** Whether this business has the client, read unlocked, ahead of any lock the act takes. */
export async function clientKnown(tx: TenantQuery, clientId: string): Promise<boolean> {
  const [row] = await tx.query<{ known: boolean }>(
    'select exists (select 1 from public.clients where business_id = $1 and id = $2::uuid) as known',
    [tx.businessId, clientId],
  );
  return row?.known === true;
}

export async function lockedClient(
  tx: TenantQuery,
  clientId: string,
): Promise<boolean | undefined> {
  const [row] = await tx.query<{ archived: boolean }>(
    `select archived_at is not null as archived from public.clients
      where business_id = $1 and id = $2::uuid for update`,
    [tx.businessId, clientId],
  );
  return row?.archived;
}

/**
 * The address on a live contact's card, as the contacts list reads it; undefined when the person
 * is not a live contact of the client (or was ever a member, or holds an active acting identity
 * or a login here that has not ended), null when the card has no address.
 */
export async function contactAddress(
  tx: TenantQuery,
  clientId: string,
  personId: string,
): Promise<string | null | undefined> {
  const [row] = await tx.query<{ address: string | null }>(
    `select (select lower(btrim(i.observed_value)) from public.person_identifiers i
              where i.business_id = l.business_id and i.person_id = l.to_record_id
                and i.kind = 'email' and i.source_system = $4 and i.retired_at is null
              order by i.last_observed_at desc, i.id limit 1) as address
       from public.live_record_links l
       join public.people p on p.business_id = l.business_id and p.id = l.to_record_id
      where l.business_id = $1 and l.link_type = $2 and l.from_record_id = $3::uuid
        and l.to_record_id = $5::uuid and ${NOT_A_MEMBER}`,
    [tx.businessId, CONTACT_LINK, clientId, BY_HAND, personId],
  );
  return row === undefined ? undefined : row.address;
}

/** The client's live invitation (pending, or accepted with its login not ended), locked when asked. */
export async function liveInvitation(
  tx: TenantQuery,
  clientId: string,
  lock: boolean,
): Promise<{ id: string; state: string; address: string; person_id: string } | undefined> {
  const [row] = await tx.query<{ id: string; state: string; address: string; person_id: string }>(
    `select id, state, address, person_id from public.invitations
      where business_id = $1 and client_id = $2::uuid
        and (state = 'pending' or (state = 'accepted' and login_ended_at is null))
      ${lock ? 'for update' : ''}`,
    [tx.businessId, clientId],
  );
  return row;
}

/**
 * Whether this business holds the address already: a pending invitation, or the confirmed
 * address of a person with a login mapped here.
 */
export async function heldHere(tx: TenantQuery, address: string): Promise<boolean> {
  const [row] = await tx.query<{ held: boolean }>(
    `select exists (select 1 from public.invitations
                     where business_id = $1 and address = $2 and state = 'pending')
         or exists (select 1 from public.person_identifiers i
                      join public.person_logins pl on pl.business_id = i.business_id
                                                  and pl.person_id = i.person_id and pl.active
                     where i.business_id = $1 and i.kind = 'email' and i.value = $2
                       and i.review_state = 'confirmed') as held`,
    [tx.businessId, address],
  );
  return row?.held === true;
}

/**
 * The contact's person row, `for key share`, taken before anything that may take the audit chain:
 * the invitation's reference to the person waits on the same row later, and a teammate editing
 * the contact holds it `for update` before its own audit, so neither waits on the other in turn.
 */
export async function lockContactRow(tx: TenantQuery, personId: string): Promise<void> {
  await tx.query('select 1 from people where business_id = $1 and id = $2 for key share', [
    tx.businessId,
    personId,
  ]);
}

/** Re-read the accepted invitation after its row lock before renewing its password link. */
export async function renewAcceptedClient(
  tx: TenantQuery,
  clientId: string,
  invitationId: string,
): Promise<boolean> {
  const live = await liveInvitation(tx, clientId, true);
  return (
    live?.id === invitationId &&
    live.state === 'accepted' &&
    (await renewPasswordLink(tx, invitationId))
  );
}
