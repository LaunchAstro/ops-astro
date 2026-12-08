// SPDX-License-Identifier: AGPL-3.0-only
//
// #2717's part of the restricted-calls contract (20261208230000): the sign-in
// definers' owner's column reads, the sign-in role's one column, and the
// address check the application executes, spread into the main lists through
// `restricted-calls-mandates.ts`. Apart from them to keep both under the line
// limit.

/**
 * Role column grants: the sign-in definers' owner reads only the columns they
 * name, and the sign-in role writes and reads one ending's session id.
 */
export const SIGN_IN_GRANTS: readonly { readonly from: string; readonly line: string }[] = [
  ...[
    'public.invitations.address',
    'public.invitations.business_id',
    'public.invitations.expires_at',
    'public.invitations.state',
    'public.logins.business_id',
    'public.logins.provider',
    'public.logins.subject',
    'public.person_identifiers.business_id',
    'public.person_identifiers.kind',
    'public.person_identifiers.person_id',
    'public.person_identifiers.review_state',
    'public.person_identifiers.value',
    'public.person_logins.active',
    'public.person_logins.business_id',
    'public.person_logins.person_id',
  ].map((column) => ({
    from: '20261208230000',
    line: `ops_astro_sign_in_owner SELECT ${column}`,
  })),
  ...['INSERT', 'SELECT'].map((act) => ({
    from: '20261208230000',
    line: `ops_astro_sign_in ${act} ops.ended_provider_sessions.session_id`,
  })),
];

/** A definer, one boolean for an address in another business; not PUBLIC. */
export const SIGN_IN_EXECUTES: readonly string[] = ['public.login_address_held_elsewhere'];
