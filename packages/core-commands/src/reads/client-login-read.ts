// SPDX-License-Identifier: AGPL-3.0-only
//
// `client_login.get` (C39-C): one client's login as it stands, spread into
// `READ_CATALOGUE` through `client-reads.ts`. `none`, `pending` with when the
// invitation lapses, or `active`, and the contact it is for, by name; and which
// contacts have an earlier login still being ended (`client-login-endings.ts`).
// Never the address or a link.
//
// `access:share` is asked at that client's party scope inside `serve`, as the
// three acts ask it at the door, so a teammate holding the key at one client
// reads that client alone. A refusal there is SCOPE_NOT_GRANTED whatever id
// was sent, so it tells nothing of another client; past it, a client of
// another business and an id naming nothing are NOT_FOUND alike.

import { checkAuthority, isUuid, subjectsOf } from '../../../core-records/src/index.ts';
import type { ClientLoginView } from '../../../core-wire/src/index.ts';
import { invalid } from '../commands/operands.ts';
import { refuseCommand, refuseNotFound } from '../commands/refusal.ts';
import { endingsOf } from './client-login-endings.ts';
import type { ReadRow } from './read-row.ts';
import { PASSWORD_LINK_RENEWABLE } from '../../../core-custody/src/index.ts';

const CLIENT_FIX = 'Send clientId as a client’s id from client.list.';

const NOT_AT_CLIENT = refuseCommand(
  'SCOPE_NOT_GRANTED',
  [],
  ['no live grant covers it', 'ask a holder who may delegate'],
);

/** The client's live invitation or login, read without a lock: a view, not a judgement. */
async function viewOf(
  tx: Parameters<ReadRow<'client_login.get'>['serve']>[0],
  clientId: string,
): Promise<ClientLoginView | undefined> {
  const [client] = await tx.query<{ id: string }>(
    'select id from clients where business_id = $1 and id = $2',
    [tx.businessId, clientId],
  );
  if (client === undefined) return undefined;
  const [live] = await tx.query<{
    state: string;
    person_id: string;
    name: string;
    expires_at: string;
    can_renew: boolean;
  }>(
    `select i.state, i.person_id, p.display_name as name,
            exists (select 1 from public.first_password_links f
              join public.login_provisions lp on lp.business_id = f.business_id and lp.id = f.provision_id
              where f.business_id = i.business_id and lp.invitation_id = i.id
                and ${PASSWORD_LINK_RENEWABLE}) as can_renew,
            to_jsonb(i.expires_at) #>> '{}' as expires_at
       from invitations i
       join people p on p.business_id = i.business_id and p.id = i.person_id
      where i.business_id = $1 and i.client_id = $2
        and ((i.state = 'pending' and i.expires_at > clock_timestamp())
          or (i.state = 'accepted' and i.login_ended_at is null))`,
    [tx.businessId, clientId],
  );
  const ending = await endingsOf(tx, clientId, live?.person_id ?? null);
  const told = ending.length === 0 ? {} : { ending };
  if (live === undefined) {
    return { clientId, state: 'none', personId: null, name: null, expiresAt: null, ...told };
  }
  const pending = live.state === 'pending';
  return {
    clientId,
    state: pending ? 'pending' : 'active',
    personId: live.person_id,
    name: live.name,
    expiresAt: pending ? live.expires_at : null,
    ...(live.can_renew ? { canRenewPassword: true } : {}),
    ...told,
  };
}

export const CLIENT_LOGIN_READS: {
  readonly 'client_login.get': ReadRow<'client_login.get'>;
} = {
  'client_login.get': {
    identifiers: ['clientId'],
    parse: ({ clientId }) =>
      isUuid(clientId)
        ? { ok: true, operands: { clientId: clientId.toLowerCase() } }
        : { ok: false, refusal: invalid('clientId', CLIENT_FIX) },
    spine: false,
    authority: 'holds-any-grant',
    outsiderNotFound: false,
    disclosed: (answer) => ('login' in answer ? answer.login.clientId : undefined),
    async serve(tx, session, { clientId }) {
      const asked = await checkAuthority(tx, subjectsOf(session), {
        collection: 'access',
        action: 'share',
        scope: { kind: 'party', id: clientId },
      });
      if (!asked.ok) return NOT_AT_CLIENT;
      const login = await viewOf(tx, clientId);
      return login === undefined ? refuseNotFound(['clientId']) : { ok: true, login };
    },
  },
};
