// SPDX-License-Identifier: AGPL-3.0-only
//
// A task message's mentions once its author has edited it (#4061), in the edit's
// own transaction, under the task's and the message's locks. Whoever the edit
// names for the first time is told once, as a new message tells them
// (`raiseMentions`); one told before is not told again, read or not. One the
// words no longer name loses an entry they have not read, and keeps one they have.

import type { TenantQuery } from '../tenancy/database.ts';

interface EditedMessage {
  readonly taskId: string;
  readonly commentId: string;
}

/**
 * Those of `personIds`, in lower case, told of this message by a mention that was
 * not taken back since. Such a one is neither judged nor told again.
 */
export async function toldByMention(
  tx: TenantQuery,
  message: EditedMessage,
  personIds: readonly string[],
): Promise<ReadonlySet<string>> {
  const rows = await tx.query<{ readonly id: string }>(
    `select i.recipient_person_id as id from public.inbox_items i
      where i.business_id = $1 and i.subject_record_id = $2 and i.fact_kind = 'record'
        and i.fact_id = $3 and i.recipient_person_id = any($4::uuid[])
        and i.reason in ('mention', 'client_comment') and i.work_state <> 'withdrawn'`,
    [tx.businessId, message.taskId, message.commentId, personIds],
  );
  return new Set(rows.map((row) => row.id.toLowerCase()));
}

/** Whether `@name` stands in the words, and not as the start of a longer word. */
export function stillNames(words: string, name: string): boolean {
  const token = `@${name}`;
  for (let at = words.indexOf(token); at !== -1; at = words.indexOf(token, at + 1)) {
    if (!/^[\p{L}\p{N}_]/u.test(words.slice(at + token.length))) return true;
  }
  return false;
}

/**
 * Take back what the edit leaves without a reason: an unread mention of one it
 * neither names nor whose `@name` still stands in the words, and an unread
 * reply entry of one it now mentions, who has the mention instead (#4056).
 * The edit names only whom it chose, as no read says whom the old words named, so a
 * name still standing keeps its entry. The entries are held in the order every
 * close takes them (`news.ts`); one read meanwhile stays closed as it was.
 */
export async function withdrawUnnamed(
  tx: TenantQuery,
  message: EditedMessage & { readonly body: string },
  named: readonly string[],
): Promise<void> {
  const open = await tx.query<{
    readonly id: string;
    readonly reason: string;
    readonly person: string;
    readonly name: string;
  }>(
    `select i.id, i.reason, i.recipient_person_id as person, p.display_name as name
       from public.inbox_items i
       join public.people p on p.business_id = i.business_id and p.id = i.recipient_person_id
      where i.business_id = $1 and i.subject_record_id = $2 and i.fact_kind = 'record'
        and i.fact_id = $3 and i.reason in ('mention', 'client_comment', 'reply')
        and i.work_state = 'open'
      order by i.id
        for no key update of i`,
    [tx.businessId, message.taskId, message.commentId],
  );
  const now = new Set(named.map((id) => id.toLowerCase()));
  const gone = open.filter((entry) => {
    const chosen = now.has(entry.person.toLowerCase());
    return entry.reason === 'reply' ? chosen : !chosen && !stillNames(message.body, entry.name);
  });
  if (gone.length === 0) return;
  await tx.query(
    `update public.inbox_items set work_state = 'withdrawn', closed_at = now()
      where business_id = $1 and id = any($2::uuid[]) and work_state = 'open'`,
    [tx.businessId, gone.map((entry) => entry.id)],
  );
}
