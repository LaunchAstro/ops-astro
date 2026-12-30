// SPDX-License-Identifier: AGPL-3.0-only
//
// The rows a client's login's acts read (`client-login.ts`, split out for its
// line cap): the client's row under its lock, the address on a live contact's
// card, the client's live invitation, and whether this business holds an
// address already.

import { renewPasswordLink } from '../../../core-custody/src/index.ts';
import {
  refuseCommand,
  type CommandRefusal,
  type TenantQuery,
  type TransactionQuery,
} from '../../../core-records/src/index.ts';
import { CARD_SOURCES, CONTACT_LINK } from '../../../core-records/src/people/contacts.ts';
import { NOT_A_MEMBER } from '../../../core-records/src/people/contact-locks.ts';
import { applied, refused, type HandlerOutcome } from './outcome.ts';
import { isRetryableViolation } from './register-store.ts';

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
                and i.kind = 'email' and i.source_system = any($4::text[]) and i.retired_at is null
              order by i.last_observed_at desc, i.id limit 1) as address
       from public.live_record_links l
       join public.people p on p.business_id = l.business_id and p.id = l.to_record_id
      where l.business_id = $1 and l.link_type = $2 and l.from_record_id = $3::uuid
        and l.to_record_id = $5::uuid and ${NOT_A_MEMBER}`,
    [tx.businessId, CONTACT_LINK, clientId, CARD_SOURCES, personId],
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

const SIGNED_IN = refuseCommand(
  'TRANSITION_NOT_PERMITTED',
  ['clientId'],
  [
    'This client has already signed in with a password, so no set-password link was sent.',
    'If they have forgotten it, they can use Forgot password on the sign-in page.',
  ],
);
const UNCHECKED = refuseCommand(
  'TRANSITION_NOT_PERMITTED',
  ['clientId'],
  [
    'We could not check whether this client already has a password, so no set-password link was sent. Try again later.',
    'If they have forgotten their password, they can use Forgot password on the sign-in page.',
  ],
);

/** The handler's transaction is the store's: its savepoint keeps a failed read from failing it. */
function asTransaction(tx: TenantQuery): TransactionQuery {
  const held = tx as Partial<TransactionQuery>;
  if (typeof held.savepoint !== 'function')
    throw new Error('client_login.resend needs a savepoint');
  return tx as TransactionQuery;
}

/**
 * Whether the login an accepted invitation made has signed in here by password, or `unknown`
 * when that could not be read. The evidence is a person sign-in this business resolved for that
 * login. Since 13 October 2026 the API resolves only a token whose first factor is a password
 * (`FIRST_FACTOR_METHODS`, `apps/api/auth/supabase.ts`): a session a mailed set-password or reset
 * link opens is refused, and the set-password and reset steps read standing without recording an
 * attempt (`standingOf`). Client logins began on 9 December 2026, so for them every such row is a
 * password sign-in. Old first-password rows are left as they are (`20261211103521`): this is asked
 * at the time of the resend instead.
 *
 * The read runs in a savepoint, so one that fails leaves the command's transaction going and its
 * refusal is kept. The failure's code goes to the server log; a deadlock victim is thrown on, for
 * the envelope to try the command once more.
 */
export async function signedInByPassword(
  tx: TenantQuery,
  invitationId: string,
): Promise<boolean | 'unknown'> {
  let signedIn = false;
  let fault: unknown;
  const read = await asTransaction(tx).savepoint(async (inner) => {
    try {
      const [row] = await inner.query<{ signed_in: boolean }>(
        `select exists (select 1 from public.first_password_links f
          join public.login_provisions p on p.business_id = f.business_id and p.id = f.provision_id
          join public.authentication_attempts a
            on a.business_id = f.business_id and a.login_id = f.login_id
         where f.business_id = $1 and p.invitation_id = $2 and p.state = 'done'
           and a.owner = 'person_login' and a.outcome = 'resolved' and a.provider = 'supabase'
        ) as signed_in`,
        [inner.businessId, invitationId],
      );
      signedIn = row?.signed_in === true;
    } catch (error) {
      fault = error;
      throw error;
    }
  });
  if (read) return signedIn;
  if (isRetryableViolation(fault)) throw fault;
  const { code } = (fault ?? {}) as { readonly code?: unknown };
  console.warn(`client_login.resend: the password sign-in read failed (${String(code)})`);
  return 'unknown';
}

/**
 * Re-read the accepted invitation after its row lock, then renew its password link unless its
 * login has already signed in by password; the resend's outcome either way.
 */
export async function renewAcceptedClient(
  tx: TenantQuery,
  clientId: string,
  invitationId: string,
  nothingLive: CommandRefusal,
): Promise<HandlerOutcome> {
  const live = await liveInvitation(tx, clientId, true);
  if (live?.id !== invitationId || live.state !== 'accepted') return refused(nothingLive);
  const signedIn = await signedInByPassword(tx, invitationId);
  if (signedIn === 'unknown') return refused(UNCHECKED);
  if (signedIn) return refused(SIGNED_IN);
  if (!(await renewPasswordLink(tx, invitationId))) return refused(nothingLive);
  return applied(invitationId, null, {
    invitationId,
    clientId,
    state: 'accepted',
    passwordLink: 'owed',
  });
}
