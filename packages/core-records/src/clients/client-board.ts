// SPDX-License-Identifier: AGPL-3.0-only
// The board's projection is one statement: reach, facts, links and readable task counts
// share a snapshot. No external identifiers or contact addresses leave this read.
// The main contact is named with or without a client login; a teammate is not named as one.
import type { TenantQuery } from '../tenancy/database.ts';
import { EFFECTIVE, type Subject } from '../authority/grants.ts';
import { readableTaskCondition, readableTaskParams } from '../authority/readable-scope.ts';
import { NEVER_ON_THE_TEAM } from '../people/contact-locks.ts';
import { slotOf, TASK_SPINE } from '../tasks/spine.ts';

const CLIENT = slotOf(TASK_SPINE, 'client');
const STATE = slotOf(TASK_SPINE, 'state');

export interface BoardClient {
  readonly clientId: string;
  readonly name: string;
  readonly industry: string | null;
  readonly lifecycle: string | null;
  readonly type: string | null;
  readonly mainContact: string | null;
  readonly source: string | null;
  /** The ad campaign of the first enquiry that named one (#3344), as it was sent. */
  readonly campaign: string | null;
  readonly tags: readonly string[];
  readonly services: readonly string[];
  readonly monthlyValue: number | null;
  readonly open: number;
  readonly createdAt: string;
}

const namesOf = (link: 'service' | 'tag', type: 'service' | 'client_tag'): string =>
  `array(select linked.data ->> 'name' from public.live_record_links l
     join public.records linked on linked.business_id = l.business_id
      and linked.id = l.to_record_id and linked.deleted_at is null
     join public.record_types lt on lt.business_id = linked.business_id
      and lt.id = linked.record_type_id and lt.key = '${type}'
    where l.business_id = c.business_id and l.from_record_id = c.id
      and l.link_type = '${link}'
    order by lower(linked.data ->> 'name'), linked.id)`;

const BOARD_SQL = `${EFFECTIVE}, mine as (
       select e.* from effective e where e.business_id = $1
        and exists (select 1 from jsonb_to_recordset($2::text::jsonb)
          as subject(kind text, id uuid, keys jsonb, active_only boolean)
          where subject.kind = e.subject_kind and subject.id = e.subject_id
            and subject.keys is null
            and (not subject.active_only or subject.kind <> 'actor'
              or exists (select 1 from public.actors a where a.business_id = $1
                          and a.id = subject.id and a.active)))
     )
     select exists(select 1 from mine) as held, c.id::text as "clientId", c.name,
            nullif(btrim(rec.data ->> 'industry'), '') as industry,
            nullif(btrim(rec.data ->> 'lifecycle'), '') as lifecycle,
            nullif(btrim(rec.data ->> 'client_type'), '') as type,
            nullif(btrim(rec.data ->> 'source'), '') as source,
            (select btrim(e.attribution ->> 'utmCampaign') from public.enquiries e
              where e.business_id = c.business_id and e.client_id = c.id
                and btrim(e.attribution ->> 'utmCampaign') <> ''
              order by e.received_at, e.id limit 1) as campaign,
            case when jsonb_typeof(rec.data -> 'monthly_value') = 'number'
              then (rec.data ->> 'monthly_value')::numeric else null end as "monthlyValue",
            (select p.display_name from public.live_record_links l
               join public.people p on p.business_id = l.business_id and p.id = l.to_record_id
               join public.records person on person.business_id = p.business_id
                and person.id = p.id and person.deleted_at is null
               join public.record_types pt on pt.business_id = person.business_id
                and pt.id = person.record_type_id and pt.key = 'person'
              where l.business_id = c.business_id and l.from_record_id = c.id
                and l.link_type = 'contact' and l.is_main and ${NEVER_ON_THE_TEAM}
              order by l.started_at, l.id limit 1) as "mainContact",
            ${namesOf('tag', 'client_tag')} as tags,
            ${namesOf('service', 'service')} as services,
            (select count(*)::int from public.records r
               join public.record_types t on t.business_id = r.business_id and t.id = r.record_type_id
               left join public.records s on s.business_id = r.business_id and s.id = r.${STATE}
              where r.business_id = c.business_id and t.key = 'task' and r.${CLIENT} = c.id
                and r.deleted_at is null
                and coalesce(s.data ->> 'machine_category', '') not in ('completed', 'cancelled')
                and ${readableTaskCondition('r', 3)}) as open,
            c.created_at::text as "createdAt"
       from (select 1) as one
       left join public.clients c on c.business_id = $1 and c.archived_at is null
        and exists(select 1 from mine m where m.scope_kind = 'business'
          or (m.scope_kind = 'party' and m.scope_id = c.id))
       left join public.records rec on rec.business_id = c.business_id and rec.id = c.id
        and rec.deleted_at is null
      order by lower(c.name), c.id`;

/** Null means no live grant; an empty array means an authorised empty book. */
export async function clientBoard(
  tx: TenantQuery,
  subjects: readonly Subject[],
): Promise<readonly BoardClient[] | null> {
  const rows = await tx.query<
    Omit<BoardClient, 'clientId'> & { readonly held: boolean; readonly clientId: string | null }
  >(BOARD_SQL, [
    tx.businessId,
    JSON.stringify(
      subjects.map((s) => ({
        kind: s.kind,
        id: s.id,
        keys: s.within ?? null,
        active_only: s.whileActive === true,
      })),
    ),
    ...readableTaskParams(subjects),
  ]);
  if (rows[0]?.held !== true) return null;
  return rows.flatMap(({ held: _held, ...row }) =>
    row.clientId === null
      ? []
      : [
          {
            ...row,
            clientId: row.clientId,
            monthlyValue: row.monthlyValue === null ? null : Number(row.monthlyValue),
            createdAt: new Date(row.createdAt).toISOString(),
          },
        ],
  );
}
