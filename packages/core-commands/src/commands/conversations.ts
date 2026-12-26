// SPDX-License-Identifier: AGPL-3.0-only
//
// A person's conversation with the agent (AW-03), its two writes.
//
// `conversation.start` is the first message: the conversation's identity is
// minted with it, so opening and closing the drawer without sending anything
// writes no row. `conversation.message` adds its owner's next message and
// moves the conversation's last activity, which is what the wrap-up at quiet
// and the purge window are measured from. The owner is the verified session,
// never the body, and a conversation is its owner's alone: anyone else is
// refused `SCOPE_NOT_GRANTED` whatever grants they hold, because the read-any
// grant reads and never writes.
//
// The message text is stored and nowhere else: the answer carries the ids
// and the address, the register stores that answer, and the audit event
// carries the payload's digest only.

import { randomUUID } from 'node:crypto';
import { checkAuthority, subjectsOf } from '../../../core-records/src/index.ts';
import type { Session, TenantQuery } from '../../../core-records/src/index.ts';
import { checkAuthorityAt, lockedInstant } from '../../../core-runtime/src/index.ts';
import type { CommandContext } from './context.ts';
import {
  bothWaitFirst,
  markRefusedForPage,
  waitsFirst,
  type PageRefusal,
} from './conversation-context.ts';
import type { Page } from './conversation-page.ts';
import {
  BODY_LIMIT,
  bounded,
  startFieldsOf,
  TITLE_LIMIT,
  type Scope,
  type StartFields,
} from './conversation-start-fields.ts';
import { pageTaskOf } from './conversation-page-task.ts';
import { cutWithEllipsis } from './ellipsis.ts';
import { followModel } from './conversation-agents.ts';
import { keepModel } from './conversation-model.ts';
import { isIdentifier } from './operands.ts';
import { applied, refused, type HandlerOutcome } from './outcome.ts';
import { isCommandRefusal, refuseCommand, refuseNotFound, type CommandRefusal } from './refusal.ts';

export { bounded, TITLE_LIMIT } from './conversation-start-fields.ts';
export const DEFAULT_TITLE = 'New conversation';

/** The conversation's address: the page C36 draws, and the API's read of it. */
export const conversationAddress = (conversationId: string): string => `/agent/${conversationId}`;

/** `conversation:write` across the business: the owner's key to their own conversations. */
export const OWN_WRITE = {
  collection: 'conversation',
  action: 'write',
  scope: { kind: 'business', id: null },
} as const;

/**
 * Whether the caller still holds their own conversations: a member holding
 * `conversation:write`, which `conversation.read` and `conversation.list` ask
 * of the owner and the exchange asks before it reads or keeps a reply. A
 * writer passes what it holds: the instant read once its locks are held (a
 * grant that ends at or before it no longer counts) and the grant ids it holds
 * for share (a check resting on none of them does not count).
 */
export async function holdsOwnConversations(
  tx: TenantQuery,
  session: Session,
  under?: { readonly at: string; readonly held: ReadonlySet<string> },
): Promise<boolean> {
  if (session.roleKey === null) return false;
  if (under === undefined) return (await checkAuthority(tx, subjectsOf(session), OWN_WRITE)).ok;
  const own = await checkAuthorityAt(tx, subjectsOf(session), OWN_WRITE, under.at);
  return own.ok && own.value.some((grant) => under.held.has(grant.id));
}

/**
 * The cited task, if the caller may read it, and the instant read once its row
 * is locked. A task that is not there, is in the trash, or is not the caller's
 * to read is one answer, `NOT_FOUND`, so citing a task tells the caller nothing
 * they could not already read. Read is asked before the row is taken, so a
 * caller who cannot read it waits on no task write and holds no lock on it.
 * Then the row is read `for share`, the page's client with it, which covers
 * the `for key share` the scope's foreign key takes, and both grants are
 * asked again at the instant after that wait and the audit chain's
 * (`bothWaitFirst`, #444): one that lapsed or was ended in either wait no longer
 * counts. A page added beside it is judged there too, as the exchange judges
 * it: refused, the message is kept and marked, as one on no cited task is.
 */
async function citable(
  tx: TenantQuery,
  context: CommandContext,
  scope: Scope,
  page: Page | null,
): Promise<{ readonly at: string; readonly pageRefused: PageRefusal | null } | CommandRefusal> {
  const subjects = subjectsOf(context.session);
  const read = {
    collection: 'task',
    action: 'read',
    scope: { kind: 'record', id: scope.id },
  } as const;
  const live = (lock: '' | 'for key share') =>
    tx.query<{ readonly id: string }>(
      `select id from records
        where business_id = $1 and id = $2 and record_type_id = $3 and deleted_at is null
        ${lock}`,
      [tx.businessId, scope.id, context.spine.taskTypeId],
    );
  if ((await live('')).length === 0) return refuseNotFound(['scope']);
  if (!(await checkAuthorityAt(tx, subjects, read, await lockedInstant(tx))).ok) {
    return refuseNotFound(['scope']);
  }
  const judged = await bothWaitFirst(tx, context.session, scope.id, page?.address ?? null);
  // Refused here, so no row lock is waited on once the chain is held (SEC2-2).
  if (judged.cited === 'SCOPE_NOT_GRANTED' || judged.cited === 'NOT_FOUND') {
    return refuseNotFound(['scope']);
  }
  const pageRefused = judged.page ?? judged.cited;
  if ((await live('for key share')).length === 0) return refuseNotFound(['scope']);
  const at = await lockedInstant(tx);
  // The door's grant first, as the door asked it.
  const own = await checkAuthorityAt(tx, subjects, OWN_WRITE, at);
  if (!own.ok) return own.refusal;
  const reads = (await checkAuthorityAt(tx, subjects, read, at)).ok;
  return reads ? { at, pageRefused } : refuseNotFound(['scope']);
}

/**
 * The start's waits, then its grants asked after them: a cited task's and a page
 * beside it through `citable`; with none cited, the added page's task as a
 * message judges it, and the audit chain (SEC2-1).
 */
async function startAdmitted(
  tx: TenantQuery,
  context: CommandContext,
  scope: Scope | null,
  page: Page | null,
): Promise<{ readonly pageRefused: PageRefusal | null } | CommandRefusal> {
  if (scope !== null) return await citable(tx, context, scope, page);
  const pageTask = await pageTaskOf(tx, null, page?.address ?? null);
  const pageRefused = await waitsFirst(tx, context.session, pageTask);
  const subjects = subjectsOf(context.session);
  const own = await checkAuthorityAt(tx, subjects, OWN_WRITE, await lockedInstant(tx));
  return own.ok ? { pageRefused } : own.refusal;
}

export async function startConversation(
  tx: TenantQuery,
  context: CommandContext,
  fields: StartFields,
): Promise<HandlerOutcome> {
  const checked = startFieldsOf(fields);
  if (isCommandRefusal(checked)) return refused(checked);
  const { scope, page } = checked;
  const admitted = await startAdmitted(tx, context, scope, page);
  if (!('pageRefused' in admitted)) return refused(admitted);
  const { pageRefused } = admitted;
  const { session } = context;
  const subject = typeof fields.subject === 'string' ? fields.subject.trim() : null;
  const named = typeof fields.title === 'string' ? fields.title.trim() : undefined;
  const title = named ?? cutWithEllipsis(subject ?? DEFAULT_TITLE, TITLE_LIMIT);
  const conversationId = randomUUID();
  const messageId = randomUUID();
  await tx.query(
    `insert into conversations
       (business_id, id, owner_actor_id, owner_person_id, title, subject, scope_kind,
        scope_record_id, page_address, page_shows)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [
      tx.businessId,
      conversationId,
      session.actorId,
      session.personId,
      title,
      subject,
      scope?.kind ?? null,
      scope?.id ?? null,
      page?.address ?? null,
      page?.shows.trim() ?? null,
    ],
  );
  // CS-7.30: kept before the commit, so the first exchange asks for it; refused, nothing kept.
  const notKept = await keepModel(tx, session, conversationId, fields.model ?? null);
  if (notKept !== undefined) return refused(notKept);
  await followModel(tx, context, conversationId, fields.model ?? null);
  await tx.query(
    `insert into conversation_messages
       (business_id, id, conversation_id, role, author_actor_id, body)
     values ($1, $2, $3, 'person', $4, $5)`,
    [tx.businessId, messageId, conversationId, session.actorId, fields.body],
  );
  const asked = { conversationId, messageId };
  if (pageRefused !== null) await markRefusedForPage(tx, session, asked, pageRefused);
  return applied(null, null, { ...asked, address: conversationAddress(conversationId) });
}

export interface MessageFields {
  readonly conversationId: unknown;
  readonly body: unknown;
}

export const NOT_YOURS: CommandRefusal = refuseCommand(
  'SCOPE_NOT_GRANTED',
  [],
  [
    'A conversation is its owner’s alone; only its owner adds to it.',
    'Start a conversation of your own.',
  ],
);

export const PURGED: CommandRefusal = refuseCommand(
  'TRANSITION_NOT_PERMITTED',
  [],
  [
    'This conversation’s messages have been purged; its address shows the wrap-up.',
    'Start a new conversation, citing this one’s address.',
  ],
);

/** #2209 C: an archived thread takes nothing new until its owner brings it back. */
export const ARCHIVED: CommandRefusal = refuseCommand(
  'TRANSITION_NOT_PERMITTED',
  [],
  [
    'This conversation is archived; it takes no message, title, page or model while it is.',
    'Unarchive it first (conversation.unarchive), or start a new conversation.',
  ],
);

const BODY_INVALID: CommandRefusal = refuseCommand(
  'FIELD_VALUE_INVALID',
  ['body'],
  [`Send the message as body, 1 to ${BODY_LIMIT} characters.`],
);

/** The thread a message goes to, locked: its task scope and page, or why it takes none. */
async function lockedForMessage(
  tx: TenantQuery,
  context: CommandContext,
  conversationId: string,
): Promise<CommandRefusal | { readonly scope: string | null; readonly address: string | null }> {
  // The row lock orders this message against the wrap-up and the purge, which
  // take the same lock: a message never lands in a body being purged. The race
  // tests wait on this select's text ('body_purged_at, scope_record_id from
  // conversations'), so archived_at leads the column list.
  const rows = await tx.query<{
    readonly owner_actor_id: string;
    readonly body_purged_at: Date | null;
    readonly scope_record_id: string | null;
    readonly page_address: string | null;
    readonly archived_at: Date | null;
  }>(
    `select archived_at, owner_actor_id, page_address, body_purged_at, scope_record_id from conversations
      where business_id = $1 and id = $2
      for update`,
    [tx.businessId, conversationId],
  );
  const conversation = rows[0];
  if (conversation === undefined) return refuseNotFound();
  if (conversation.owner_actor_id !== context.session.actorId) return NOT_YOURS;
  if (conversation.body_purged_at !== null) return PURGED;
  if (conversation.archived_at !== null) return ARCHIVED;
  return { scope: conversation.scope_record_id, address: conversation.page_address };
}

export async function messageConversation(
  tx: TenantQuery,
  context: CommandContext,
  fields: MessageFields,
): Promise<HandlerOutcome> {
  if (!bounded(fields.body, BODY_LIMIT)) return refused(BODY_INVALID);
  if (!isIdentifier(fields.conversationId)) return refused(refuseNotFound());
  const locked = await lockedForMessage(tx, context, fields.conversationId);
  if (isCommandRefusal(locked)) return refused(locked);
  const page = await pageTaskOf(tx, locked.scope, locked.address);
  const pageRefused = await waitsFirst(tx, context.session, page);
  const messageId = randomUUID();
  // Stamped after the row lock, so messages list in the order kept (#444).
  // The grant the door asked is asked again at that clock: one that lapsed
  // while this waited for the row no longer counts.
  const at = await lockedInstant(tx);
  const still = await checkAuthorityAt(tx, subjectsOf(context.session), OWN_WRITE, at);
  if (!still.ok) return refused(still.refusal);
  await tx.query(
    `insert into conversation_messages
       (business_id, id, conversation_id, role, author_actor_id, body, created_at, context_epoch)
     values ($1, $2, $3, 'person', $4, $5, $6::text::timestamptz,
             (select context_epoch from conversations where business_id = $1 and id = $3))`,
    [tx.businessId, messageId, fields.conversationId, context.session.actorId, fields.body, at],
  );
  await tx.query(
    `update conversations set last_activity_at = greatest($3::text::timestamptz, last_activity_at)
      where business_id = $1 and id = $2`,
    [tx.businessId, fields.conversationId, at],
  );
  const asked = { conversationId: fields.conversationId, messageId };
  if (pageRefused !== null) await markRefusedForPage(tx, context.session, asked, pageRefused);
  return applied(null, null, { ...asked, address: conversationAddress(fields.conversationId) });
}
