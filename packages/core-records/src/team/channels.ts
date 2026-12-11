// SPDX-License-Identifier: AGPL-3.0-only
import { advisoryLock, type TenantQuery } from '../tenancy/database.ts';
import { chatsNow } from '../inbox/access.ts';
import type { ConversationTypes } from './conversations.ts';

export function channelNameOf(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const name = value.trim().toLowerCase();
  return /^[a-z0-9-]{1,80}$/u.test(name) ? name : undefined;
}

export function channelAboutOf(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 2000) return undefined;
  // oxlint-disable-next-line no-control-regex -- plain descriptions permit newlines but no other controls
  return /[\u0000-\u0009\u000B-\u001F\u007F]/u.test(value) ? undefined : value.trim();
}

/** The fresh statement after this lock sees a competing create or rename's committed name. */
export async function availableChannelName(
  tx: TenantQuery,
  types: ConversationTypes,
  name: string,
  except: string | null = null,
): Promise<boolean> {
  await advisoryLock(tx, `chat.channel-name:${tx.businessId}:${name}`);
  const rows = await tx.query(
    `select 1 from public.records where business_id = $1 and record_type_id = $2
      and deleted_at is null and txt_1 = 'channel' and txt_2 = $3
      and ($4::uuid is null or id <> $4::uuid)`,
    [tx.businessId, types.conversationTypeId, name, except],
  );
  return rows.length === 0;
}

export interface ChannelSummary {
  readonly conversationId: string;
  readonly name: string;
  readonly about: string | null;
  readonly memberCount: number;
  readonly joined: boolean;
}

/** Staff discover metadata only. Membership remains necessary for every message read. */
export async function listChannels(
  tx: TenantQuery,
  types: ConversationTypes,
  personId: string,
): Promise<readonly ChannelSummary[]> {
  return await tx.query<ChannelSummary>(
    `select r.id as "conversationId", r.txt_2 as name, r.data ->> 'chat_about' as about,
       (select count(*)::int from public.team_conversation_members m
         where m.business_id = r.business_id and m.conversation_id = r.id
           and m.left_at is null) as "memberCount",
       exists (select 1 from public.team_conversation_members m
         where m.business_id = r.business_id and m.conversation_id = r.id
           and m.person_id = $3 and m.left_at is null) as joined
     from public.records r where r.business_id = $1 and r.record_type_id = $2
       and r.deleted_at is null and r.txt_1 = 'channel' and ${chatsNow('$3')}
     order by r.txt_2, r.id`,
    [tx.businessId, types.conversationTypeId, personId],
  );
}
