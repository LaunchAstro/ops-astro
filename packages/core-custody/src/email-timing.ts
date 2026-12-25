// SPDX-License-Identifier: AGPL-3.0-only
//
// When an inbox item is emailed (AW-07b, owner answer 10, CS-16.9). The
// delivery worker calls one of two entries and the send itself is the
// broker's (`broker-email.ts`):
//
// - `emailAtOnce`, for one item: a decision or an incident always, one email
//   per item, whatever the person chose; any other item only when its
//   recipient chose `instant` for its category.
// - `emailDailyBatch`, for one person: every other open, owed item they have
//   not seen and chose to hear about in the daily batch, in at most one email
//   a day. Several items link the inbox; a single item links itself.
//
// The person's choice per category (instant, daily batch, off) is MP-2-11's
// setting (CS-2.17), read here through `EmailPreferences` and never written.
// That setting is not on this branch, so every caller hands in a source, and
// the one tests use is made up (its `mock` is true). A choice silences email
// only: it never removes, clears or hides an item, and in-app stays on.
//
// Relationship mail to a client takes the client's one email a week; the
// batch drops an item whose client's week is spent and the item stands. Who
// was batched today, and which client was mailed this week, are read from the
// attempts under a lock on their key (`email-class.ts`).

import {
  INBOX_REASONS,
  readableNow,
  toldAtOnce,
  type BusinessId,
  type Database,
  type InboxReason,
  type TenantQuery,
} from '../../core-records/src/index.ts';
import type { Broker } from './broker-types.ts';
import { clientWeekAvailable } from './email-week-available.ts';
import {
  askOne,
  checkItem,
  deliver,
  emailResult,
  recordAsked,
  stillReadable,
  type Asked,
  type CheckedItem,
  type EmailResult,
  type MailSettings,
  type Room,
} from './broker-email.ts';
import { DAY_MS, WEEK_MS, NOTHING_SENT, windowSpent, type DeliverRefusal } from './email-class.ts';

export type EmailChoice = 'instant' | 'daily_batch' | 'off';

/** MP-2-11's per-person, per-category email choice, read only. */
export interface EmailPreferences {
  /** True while the source is made up: MP-2-11's setting has not landed here. */
  readonly mock: boolean;
  choice(tx: TenantQuery, personId: string, reason: InboxReason): Promise<EmailChoice>;
}

export interface EmailTiming {
  readonly broker: Broker;
  readonly mail: MailSettings;
  readonly preferences: EmailPreferences;
  /** The batch window, a day unless staging shortens it. */
  readonly dayMs?: number;
  /**
   * Whether the sender may still send, asked first in each send's own transaction, before
   * custody is asked: the delivery worker's is its worker actor, locked and active. Unset, as
   * for a send no worker makes, nothing is asked.
   */
  readonly standing?: (tx: TenantQuery) => Promise<boolean>;
}

export type DeliveryPass =
  | { readonly ok: true; readonly emails: number }
  | { readonly ok: false; readonly code: 'WORKER_REQUIRED' };

/** A pass's timing: fixed, or read again before each send (a sender check grown stale is re-run). */
export type PassTiming = EmailTiming | (() => Promise<EmailTiming>);

/** The sender's standing under the send's own transaction; unset answers yes. */
const standing = async (tx: TenantQuery, timing: EmailTiming): Promise<boolean> =>
  timing.standing === undefined || (await timing.standing(tx));

export type BatchResult =
  | { readonly ok: true; readonly items: number; readonly attemptIds: readonly string[] }
  | {
      readonly ok: false;
      readonly code:
        | 'NOTHING_WAITING'
        | 'BATCH_ALREADY_SENT'
        | 'EMAIL_AT_CEILING'
        | 'WORKER_REQUIRED'
        | DeliverRefusal;
    }
  | { readonly ok: false; readonly code: 'EMAIL_FAILED'; readonly fault: string };

/** One item now: a decision or an incident always, anything else only on `instant`. */
export async function emailAtOnce(
  database: Database,
  businessId: BusinessId,
  itemId: string,
  timing: EmailTiming,
): Promise<EmailResult | { readonly ok: false; readonly code: 'NOT_AT_ONCE' | 'WORKER_REQUIRED' }> {
  const sent = await deliver(database, businessId, timing.broker, timing.mail, async (tx, room) => {
    if (!(await standing(tx, timing))) return 'WORKER_REQUIRED';
    const [item] = await tx.query<{ readonly recipient: string; readonly reason: InboxReason }>(
      `select recipient_person_id as recipient, reason from public.inbox_items
        where business_id = $1 and id = $2 and work_state = 'open'`,
      [tx.businessId, itemId],
    );
    if (item === undefined) return 'ITEM_NOT_OPEN';
    if (
      !toldAtOnce(item.reason) &&
      (await timing.preferences.choice(tx, item.recipient, item.reason)) !== 'instant'
    ) {
      return 'NOT_AT_ONCE';
    }
    return await askOne(tx, itemId, room);
  });
  return emailResult(sent);
}

/** Resolve the finite reason choices before limiting a person's pending batch. */
async function batchReasons(
  tx: TenantQuery,
  personId: string,
  preferences: EmailPreferences,
): Promise<InboxReason[]> {
  const reasons: InboxReason[] = [];
  for (const reason of INBOX_REASONS) {
    if (toldAtOnce(reason)) continue;
    // oxlint-disable-next-line no-await-in-loop -- preferences may use this transaction
    if ((await preferences.choice(tx, personId, reason)) === 'daily_batch') reasons.push(reason);
  }
  return reasons;
}

/**
 * The person's items for today's email: open, owed, not told at once, chosen for the batch.
 * `checkItem` locks each in item id order, the order the provider's hook locks a batch's items
 * in (`broker-email-hook.ts`), so a batch and a hook for an earlier one never wait on each other
 * in a cycle.
 */
async function batchable(
  tx: TenantQuery,
  personId: string,
  preferences: EmailPreferences,
  limit: number | null,
): Promise<CheckedItem[]> {
  const rows = await tx.query<{ readonly id: string; readonly reason: InboxReason }>(
    `select i.id, i.reason from public.inbox_items i
      where i.business_id = $1 and i.recipient_person_id = $2 and i.work_state = 'open' and i.owed
        and ($3::integer is null or (
          i.reason = any($4::text[])
          and ${clientWeekAvailable('$5')}
          and exists (select 1 from public.records r
            where r.business_id = i.business_id and r.id = i.subject_record_id
              and ${readableNow('i.recipient_person_id', 'i.raised_at')})
          and not exists (select 1 from public.inbox_attention a
            where a.business_id = i.business_id and a.item_id = i.id)
          and coalesce((select a.state = 'failed' and a.evidence = any($5::text[])
            from public.inbox_delivery_attempts a
            where a.business_id = i.business_id and a.item_id = i.id and a.channel = 'email'
            order by a.observed_seq desc limit 1), true)
        ))
      order by i.id limit $3`,
    [
      tx.businessId,
      personId,
      limit,
      limit === null ? [] : await batchReasons(tx, personId, preferences),
      [...NOTHING_SENT],
    ],
  );
  const kept: CheckedItem[] = [];
  for (const row of rows) {
    if (toldAtOnce(row.reason)) continue;
    // oxlint-disable-next-line no-await-in-loop
    if ((await preferences.choice(tx, personId, row.reason)) !== 'daily_batch') continue;
    // oxlint-disable-next-line no-await-in-loop
    const item = await checkItem(tx, row.id);
    if (typeof item !== 'string') kept.push(item);
  }
  return kept;
}

/** Drop relationship items whose client's week is spent; each client's lock in a fixed order. */
async function withinCap(tx: TenantQuery, items: readonly CheckedItem[]): Promise<CheckedItem[]> {
  const clients = [
    ...new Set(
      items.flatMap((item) =>
        item.mailClass === 'relationship' && item.client !== null ? [item.client] : [],
      ),
    ),
  ].toSorted();
  const spent = new Set<string>();
  for (const client of clients) {
    // oxlint-disable-next-line no-await-in-loop
    if (await windowSpent(tx, { client }, WEEK_MS)) spent.add(client);
  }
  return items.filter(
    (item) => item.mailClass !== 'relationship' || item.client === null || !spent.has(item.client),
  );
}

/** At most one email a day for one person, covering every item waiting for it. */
export async function emailDailyBatch(
  database: Database,
  businessId: BusinessId,
  personId: string,
  timing: EmailTiming,
): Promise<BatchResult> {
  const ask = async (
    tx: TenantQuery,
    room: Room,
  ): Promise<
    Asked | 'NOTHING_WAITING' | 'BATCH_ALREADY_SENT' | 'EMAIL_AT_CEILING' | 'WORKER_REQUIRED'
  > => {
    if (!(await standing(tx, timing))) return 'WORKER_REQUIRED';
    if (await windowSpent(tx, { person: personId }, timing.dayMs ?? DAY_MS)) {
      return 'BATCH_ALREADY_SENT';
    }
    const prepared = await withinCap(
      tx,
      await batchable(tx, personId, timing.preferences, timing.mail.maxBatchItems ?? null),
    );
    if (prepared.length === 0) return 'NOTHING_WAITING';
    if (!(await room())) return 'EMAIL_AT_CEILING';
    const items = await stillReadable(tx, prepared);
    const [first] = items;
    if (first === undefined) return 'NOTHING_WAITING';
    const reserved = await recordAsked(tx, items, true);
    return {
      itemIds: items.map((item) => item.itemId),
      to: first.to,
      link: items.length === 1 ? first.itemId : null,
      reserved,
    };
  };
  const sent = await deliver(database, businessId, timing.broker, timing.mail, ask);
  if (!sent.ok) return sent;
  if (sent.state === 'failed') return { ok: false, code: 'EMAIL_FAILED', fault: sent.evidence };
  return { ok: true, items: sent.attemptIds.length, attemptIds: sent.attemptIds };
}
