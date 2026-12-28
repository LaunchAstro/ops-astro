// SPDX-License-Identifier: AGPL-3.0-only
//
// The inbox's three records (INB-1a): the recipient's item, their attention
// row and each delivery attempt, over `migrations/0042_inbox_items.sql`.
//
// An item is a pointer to a fact that is already durable somewhere else, so
// nothing here reads or writes the fact's content. The four axes come back side
// by side and are never folded into one: work state from the item, attention
// from the recipient's own row, delivery from the attempts, and access derived
// at each read from the recipient's live grants (`read.ts`). Read is not done,
// delivered is not seen, and withheld is not gone.

import { replyStaff, taskAccess } from './access.ts';
import type { TenantQuery } from '../tenancy/database.ts';

/** Why the item is owed to the recipient: CS-16.8's reasons, one each. */
export const INBOX_REASONS = [
  'decision',
  'waiting_run',
  'run_finished',
  'assignment',
  'mention',
  'incident',
  'client_comment',
  'delete_request',
  'reply',
] as const;

export type InboxReason = (typeof INBOX_REASONS)[number];

/** News, as an SQL list: closed by seeing its message (`news.ts`), where all else is owed. */
export const NEWS: string = `('mention', 'reply')`;

/** The reasons email may tell of: a reply in a thread is never emailed (#4056). */
export const MAILED_REASONS: readonly InboxReason[] = INBOX_REASONS.filter(
  (reason) => reason !== 'reply',
);

/** Where the fact lives. The item holds its identifier and nothing of it. */
export type InboxFactKind = 'gate' | 'planned_run' | 'record' | 'operation' | 'delete_request';

export type InboxWorkState = 'open' | 'cleared' | 'withdrawn';

export type { InboxAccess } from './access.ts';

export type DeliveryChannel = 'in_app' | 'email';

export type DeliveryState = 'asked' | 'accepted' | 'delivered' | 'failed';

export interface RaiseInboxItem {
  readonly recipientPersonId: string;
  readonly subjectRecordId: string;
  readonly reason: InboxReason;
  readonly fact: { readonly kind: InboxFactKind; readonly id: string };
  /** When it was raised, as timestamptz text; absent, the transaction's start. */
  readonly raisedAt?: string | undefined;
}

export interface InboxItemAxes {
  readonly id: string;
  readonly recipientPersonId: string;
  readonly reason: InboxReason;
  readonly factKind: InboxFactKind;
  readonly owed: boolean;
  readonly workState: InboxWorkState;
  readonly raisedAt: Date;
  readonly closedAt: Date | null;
  readonly seenAt: Date | null;
  readonly lastDelivery: DeliveryState | null;
}

/**
 * Pointers and identities come back only while the task is readable: a withheld
 * or gone item keeps the recipient's own facts and names neither the task, the
 * fact nor who closed it, so another client's item leaks no identifier of theirs.
 */
export type InboxItem =
  | (InboxItemAxes & Disclosed & { readonly access: 'readable' })
  | (InboxItemAxes & { readonly access: 'withheld' | 'gone' });

export interface Disclosed {
  readonly subjectRecordId: string;
  readonly factId: string;
  readonly closedByPersonId: string | null;
  /** The task's key, title and client, read in the statement that found it readable. */
  readonly task: { readonly key: string; readonly title: string | null };
  readonly clientId: string | null;
  /** Set when the subject is a team conversation (C71): `task` is its kind and a group's name. */
  readonly conversation: boolean;
  /** T2h's alert on the run the item points at, the one the task page shows; null otherwise. */
  readonly alert: InboxAlert | null;
}

/** An alert record (T2h, `core-runtime/src/alerts.ts`) as the inbox carries it. */
export interface InboxAlert {
  readonly id: string;
  readonly kind: 'settled' | 'failed' | 'cancelled' | 'awaiting_person';
  readonly waitingReason: 'needs_approval' | 'liability_unknown' | 'quarantined' | null;
  readonly raisedAt: string;
}

/** Only a finished run asks nothing back; the schema holds the same rule. */
export function owes(reason: InboxReason): boolean {
  return reason !== 'run_finished';
}

/**
 * Told at once on every channel it reaches, never batched or switched off:
 * a decision or an incident (owner answer 10, CS-16.9). The channel setting
 * refuses to quiet one and the email send never batches one.
 */
export function toldAtOnce(reason: InboxReason): boolean {
  return reason === 'decision' || reason === 'incident';
}

/**
 * Raise one item, or find the open one already raised for the same recipient,
 * subject, reason and fact, so a replayed transition raises nothing twice.
 */
export async function raiseInboxItem(tx: TenantQuery, item: RaiseInboxItem): Promise<string> {
  const values = [
    tx.businessId,
    item.recipientPersonId,
    item.subjectRecordId,
    item.reason,
    item.fact.kind,
    item.fact.id,
  ];
  const inserted = await tx.query<{ readonly id: string }>(
    `insert into public.inbox_items
       (business_id, id, recipient_person_id, subject_record_id, reason, fact_kind, fact_id, owed,
        raised_at)
     values ($1, gen_random_uuid(), $2, $3, $4, $5, $6, $7, coalesce($8::timestamptz, now()))
     on conflict (business_id, recipient_person_id, subject_record_id, reason, fact_kind, fact_id)
       where work_state = 'open' do nothing
     returning id`,
    [...values, owes(item.reason), item.raisedAt ?? null],
  );
  const id =
    inserted[0]?.id ??
    (
      await tx.query<{ readonly id: string }>(
        `select id from public.inbox_items
          where business_id = $1 and recipient_person_id = $2 and subject_record_id = $3
            and reason = $4 and fact_kind = $5 and fact_id = $6 and work_state = 'open'`,
        values,
      )
    )[0]?.id;
  if (id === undefined) throw new Error('raiseInboxItem: neither raised nor found open');
  return id;
}

/** One observation of one attempt. Attempts never move the item. */
export async function recordDeliveryAttempt(
  tx: TenantQuery,
  attempt: {
    readonly itemId: string;
    readonly channel: DeliveryChannel;
    readonly state: DeliveryState;
    readonly evidence?: string;
    /** When it was observed, if not the transaction's start (`now()`). */
    readonly observedAt?: string;
  },
): Promise<string> {
  const rows = await tx.query<{ readonly id: string }>(
    `insert into public.inbox_delivery_attempts
       (business_id, id, item_id, channel, state, evidence, observed_at)
     values ($1, gen_random_uuid(), $2, $3, $4, $5, coalesce($6::timestamptz, now()))
     returning id`,
    [
      tx.businessId,
      attempt.itemId,
      attempt.channel,
      attempt.state,
      attempt.evidence ?? null,
      attempt.observedAt ?? null,
    ],
  );
  const id = rows[0]?.id;
  if (id === undefined) throw new Error('recordDeliveryAttempt: the insert returned no row');
  return id;
}

/** The recipient's own item as `stampSeen` judges it, a reply only while they are staff. */
async function ownItem(
  tx: TenantQuery,
  personId: string,
  itemId: string,
): Promise<
  | { readonly subject: string; readonly raisedAt: string; readonly messageId: string | null }
  | undefined
> {
  const mine = await tx.query<{
    readonly subject: string;
    readonly raisedAt: string;
    readonly messageId: string | null;
  }>(
    `select i.subject_record_id as subject, i.raised_at::text as "raisedAt",
            case when i.reason in ${NEWS} and i.fact_kind = 'record' then i.fact_id::text end as "messageId"
       from public.inbox_items i
       join public.records r on r.business_id = i.business_id and r.id = i.subject_record_id
      where i.business_id = $1 and i.id = $2 and i.recipient_person_id = $3 and ${replyStaff('$3')}`,
    [tx.businessId, itemId, personId],
  );
  return mine[0];
}

/**
 * Stamp `seen` on the recipient's own attention row (INB-1d). The row is
 * written only for an item whose recipient is `personId` and whose task they
 * can read now, so nobody stamps another person's item or one about a task
 * they cannot read; a second stamp keeps the first. A mention or a reply is news,
 * so its recipient opening it closes it (#4055); with `closes` false, an agent key
 * acting for them, it stays open. Any other item is owed: seen leaves it open
 * and counted. False otherwise.
 */
export async function stampSeen(
  tx: TenantQuery,
  personId: string,
  itemId: string,
  closes = true,
): Promise<boolean> {
  // Opening needs read on the task now: an item about a task the recipient
  // cannot read (another client's, a lost grant, a conversation they left or
  // rejoined since it was raised) is answered as not theirs. The item itself is
  // asked for each time: a reply is hidden from one no longer staff, who may
  // still read the task as its client does.
  const readable = async (): Promise<boolean> => {
    const held = await ownItem(tx, personId, itemId);
    if (held === undefined) return false;
    const { subject, raisedAt, messageId } = held;
    return (await taskAccess(tx, personId, subject, raisedAt, messageId)) === 'readable';
  };
  if (!(await readable())) return false;
  // The close and the insert can each wait on another writer of the same item,
  // so all of that is asked again after them, and access lost meanwhile undoes this stamp
  // (#443). The app role cannot delete an attention row: a savepoint holds it.
  await tx.query('savepoint inbox_seen');
  // The item before its attention row, the order every close takes (`news.ts`).
  if (closes) {
    await tx.query(
      `update public.inbox_items
          set work_state = 'cleared', closed_at = now(), closed_by_person_id = $3
        where business_id = $1 and id = $2 and recipient_person_id = $3
          and reason in ${NEWS} and work_state = 'open'`,
      [tx.businessId, itemId, personId],
    );
  }
  await tx.query(
    `insert into public.inbox_attention (business_id, item_id, person_id)
     values ($1, $2, $3) on conflict (business_id, item_id) do nothing`,
    [tx.businessId, itemId, personId],
  );
  if (!(await readable())) {
    await tx.query('rollback to savepoint inbox_seen');
    await tx.query('release savepoint inbox_seen');
    return false;
  }
  await tx.query('release savepoint inbox_seen');
  return true;
}
