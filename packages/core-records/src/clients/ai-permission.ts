// SPDX-License-Identifier: AGPL-3.0-only

import type { Session } from '../identity/login-resolution.ts';
import type { TenantQuery } from '../tenancy/database.ts';
import type { ClientPrivacy, RequestOutcome } from './privacy.ts';

export async function readClientAiRequestFacts(
  tx: TenantQuery,
  clientId: string,
): Promise<{ readonly archived: boolean; readonly requestedOn: string } | undefined> {
  const [facts] = await tx.query<{ readonly archived: boolean; readonly requestedOn: string }>(
    `select archived_at is not null as archived,
            (clock_timestamp() at time zone 'Australia/Brisbane')::date::text as "requestedOn"
       from public.clients where business_id = $1 and id = $2`,
    [tx.businessId, clientId],
  );
  return facts;
}

/** Call after the client lock on writes; revocation takes that same client lock. */
export async function isClientPermissionOwner(
  tx: TenantQuery,
  session: Session,
  clientId: string,
): Promise<boolean> {
  if (session.roleKey !== null || session.credentialScope !== undefined) return false;
  const [row] = await tx.query<{ readonly held: boolean }>(
    `select exists (
       select 1 from public.invitations i
       join public.login_provisions p
         on p.business_id = i.business_id and p.invitation_id = i.id
       where i.business_id = $1 and i.client_id = $2 and i.person_id = $3
         and i.state = 'accepted' and i.login_ended_at is null and p.login_id = $4
     ) as held`,
    [tx.businessId, clientId, session.personId, session.loginId],
  );
  return row?.held === true;
}

export interface ClientAiRequest {
  readonly id: string;
  readonly enabled: boolean;
  readonly outcome: RequestOutcome;
  readonly requestedOn: string;
  readonly recordedAt: string;
  readonly requestedBy?: string;
  readonly requestedByName?: string;
  readonly requestLink?: string;
}

export interface ClientAiPermission extends ClientPrivacy {
  readonly clientId: string;
  readonly archived: boolean;
  readonly requests: readonly ClientAiRequest[];
}

/** The setting and requests share one snapshot; portal history omits identities and links. */
export async function readClientAiPermission(
  tx: TenantQuery,
  clientId: string,
  internal: boolean,
): Promise<ClientAiPermission | undefined> {
  const [row] = await tx.query<ClientAiPermission>(
    `select c.id as "clientId", c.model_egress as "modelEgress", c.model_providers as providers,
            c.handles_health as "handlesHealth", c.no_agent_edits as "noAgentEdits",
            c.archived_at is not null as archived,
            coalesce((select jsonb_agg(to_jsonb(r) order by r."recordedAt" desc, r.id desc)
              from (select id, requested_enabled as enabled, outcome,
                           requested_on::text as "requestedOn", recorded_at as "recordedAt"
                           ${
                             internal
                               ? `, requested_by as "requestedBy", request_link as "requestLink",
                             coalesce((select p.display_name from public.people p
                               where p.business_id = m.business_id and p.id::text = m.requested_by),
                               m.requested_by) as "requestedByName"`
                               : ''
                           }
                      from public.client_model_requests m
                     where m.business_id = c.business_id and m.client_id = c.id) r), '[]'::jsonb) as requests
       from public.clients c where c.business_id = $1 and c.id = $2`,
    [tx.businessId, clientId],
  );
  return row;
}
