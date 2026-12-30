// SPDX-License-Identifier: AGPL-3.0-only
//
// Team conversations, the direct half (C71-D, CS-7.25, CS-7.26).
//
// `chat.send_direct`: a direct message to a teammate is a comment on the one
// comment record, written by the comment writer `task.comment` uses
// (`writeComment`) with the audience `direct`, anchored to the pair's one
// conversation instead of a task. The envelope has already asked `chat:comment`
// and writes its audit event, `comment created (audience: direct)`, in this
// transaction; the event records that a message was sent, never what it says.
// Staff only: a client's person, an agent and the sender themselves are not a
// teammate to write to, and every such name gets the one NOT_FOUND.
// Sending moves the sender's own read marker (R36).
//
// **Authority is read again after the last lock wait.** The door admitted the
// caller before the pair and conversation locks, and a wait there can outlast
// a revocation. So both writes take the business's access lock, shared, after
// their conversation locks and read the sender's or reader's membership, the
// grant and the recipient's staff membership again under it. A revocation or
// an ended access takes it exclusively first (`lockAccess`), so it committed
// before this read, which then refuses with the door's own code
// (`AUTH_ACCESS_ENDED` for an ended access), or waits for this write to commit.
// Lock order: the access lock (shared), then the pair and conversation locks.
// A send takes the access lock at the door, as it asks the grant
// (`prepareCommand`); `chat.mark_read` asks none there, so it takes the access
// lock, shared, only after its conversation lock. Nothing that holds the
// access lock exclusively takes a conversation's. A conversation the send has
// just started goes with the refusal (the envelope's savepoint).
//
// A message's `mentions` (CS-7.42) take a task comment's path, after that re-read: each person
// named must be a current member of the conversation, or the message is refused
// `MENTION_NOT_READABLE` before it saves, and each is raised a `mention` inbox item about the
// conversation (`raiseMentions`), never the author. A reply also tells the members who wrote in
// its thread, less those it mentions (`raiseReplies`, #4056).
// Email is the batched mention rule's, not here; a reply is never emailed.
//
// `chat.mark_read`: the reader's own marker on a conversation they are in,
// moved to the newest message they saw and never back. Their own member row
// only, no grant asked, and not audited (CS-7.25): anyone else's conversation
// is NOT_FOUND. It also closes the reader's own mentions in what the call says
// was shown (#4055): the conversation's own messages up to `upTo`, or with
// `threadId` that thread's, which leaves the marker alone, as the conversation
// beside an open thread may be scrolled away from its newest message. A send
// closes nothing. An agent key marks for its person and closes nothing.

import {
  checkAuthority,
  closeShownMentions,
  directConversation,
  isStaff,
  lockConversation,
  moveReadMarker,
  noMembership,
  raiseMentions,
  raiseReplies,
  readableThreadRoot,
  readConversationMentions,
  readPositionOf,
  readConversationTypes,
  shareAccessLock,
  subjectsOf,
  writeComment,
  type ConversationTypes,
  type TenantQuery,
} from '../../../core-records/src/index.ts';
import { isInternalReader } from '../reads/tasks.ts';
import type { CommandContext } from './context.ts';
import { refuseCommand, refuseNotFound, type CommandRefusal } from './refusal.ts';
import { applied, refused, type HandlerOutcome } from './outcome.ts';
import {
  commentBodyOf,
  mentionsOf,
  NO_COMMENT_TYPE_FIXES,
  unreadableMentions,
} from './tasks-comment.ts';

const UP_TO_FIXES: readonly string[] = [
  'Send upTo as the newest message you read, its `at` exactly as chat.messages gave it.',
];

export async function sendDirect(
  tx: TenantQuery,
  context: CommandContext,
  teammateId: string,
  body: unknown,
  mentions?: unknown,
  parentId?: unknown,
): Promise<HandlerOutcome> {
  const { session } = context;
  if (!isInternalReader(session.roleKey)) return refused(refuseNotFound());
  const words = commentBodyOf(body);
  if (typeof words !== 'string') return words;
  const named = mentionsOf(mentions);
  if (!Array.isArray(named)) return named as HandlerOutcome;
  const types = await conversationTypesFor(tx, context);
  if (!('conversationTypeId' in types)) return types;
  if (teammateId.toLowerCase() === session.personId || !(await isStaff(tx, teammateId))) {
    return refused(refuseNotFound());
  }
  const conversationId = await directConversation(
    tx,
    types,
    session.personId,
    teammateId.toLowerCase(),
  );
  const lost = await standsNow(tx, context, teammateId.toLowerCase());
  if (lost !== undefined) return refused(lost);
  return await writeMessage(tx, context, types, conversationId, 'direct', words, named, parentId);
}

/**
 * A message into a conversation whose lock the caller holds: a comment on the
 * one comment record with the conversation's audience, its mentions raised,
 * then the sender's own marker past it (R36). The one path for a direct and a
 * group message.
 */
export async function writeMessage(
  tx: TenantQuery,
  context: CommandContext,
  types: ConversationTypes,
  conversationId: string,
  audience: 'direct' | 'group',
  words: string,
  named: readonly string[],
  parentId?: unknown,
): Promise<HandlerOutcome> {
  if (!(await parentAllowed(tx, context, conversationId, parentId)))
    return refused(refuseNotFound());
  const authorActorId = context.session.actorId;
  const mentioned = await readConversationMentions(
    tx,
    conversationId,
    named,
    typeof parentId === 'string' ? parentId : null,
  );
  const unreadable = mentioned.filter((person) => !person.readable);
  if (unreadable.length > 0) {
    return await unreadableMentions(tx, authorActorId, named, unreadable);
  }
  const commentId = await writeComment(tx, types.commentTypeId, {
    taskId: null,
    parentId: typeof parentId === 'string' ? parentId : null,
    conversationId,
    authorActorId,
    commentType: 'note',
    audience,
    body: words,
    source: context.entryPoint,
  });
  await mentionMessage(
    tx,
    { taskId: conversationId, commentId, authorActorId, audience },
    mentioned,
  );
  if (typeof parentId === 'string') await raiseReplies(tx, commentId, mentioned);
  await moveReadMarker(tx, conversationId, context.session.personId, 'now');
  return applied(conversationId, null, { conversationId, commentId });
}

async function mentionMessage(
  tx: TenantQuery,
  about: Omit<Parameters<typeof raiseMentions>[1], 'postedAt'>,
  named: Parameters<typeof raiseMentions>[2],
): Promise<void> {
  const posted = await tx.query<{ readonly at: string }>(
    'select ts_1::text as at from public.records where business_id = $1 and id = $2',
    [tx.businessId, about.commentId],
  );
  await raiseMentions(tx, { ...about, postedAt: posted[0]?.at }, named);
}

async function parentAllowed(
  tx: TenantQuery,
  context: CommandContext,
  conversationId: string,
  parentId: unknown,
): Promise<boolean> {
  if (parentId === null || parentId === undefined) return true;
  return (
    context.session.credentialScope === undefined &&
    (await readableThreadRoot(tx, conversationId, context.session.personId, parentId))
  );
}

/** The conversation types, or the refusal a business without them is owed. */
export async function conversationTypesFor(
  tx: TenantQuery,
  context: CommandContext,
): Promise<ConversationTypes | HandlerOutcome> {
  const types = await readConversationTypes(tx);
  return (
    types ??
    refused(
      refuseCommand(
        'DEPENDENCY_NOT_LANDED',
        [context.declaration.name, 'team_conversation'],
        NO_COMMENT_TYPE_FIXES,
      ),
    )
  );
}

export async function markOwnRead(
  tx: TenantQuery,
  context: CommandContext,
  conversationId: string,
  upTo: unknown,
  threadId?: unknown,
): Promise<HandlerOutcome> {
  if (!isInternalReader(context.session.roleKey)) return refused(refuseNotFound());
  const position = readPositionOf(upTo);
  if (position === undefined) {
    return refused(refuseCommand('FIELD_VALUE_INVALID', ['upTo'], UP_TO_FIXES));
  }
  // The key in the form a send takes it: one conversation, one lock.
  const key = conversationId.toLowerCase();
  await lockConversation(tx, key);
  const lost = await standsNow(tx, context, null);
  if (lost !== undefined) return refused(lost);
  const reader = context.session.personId;
  const thread = typeof threadId === 'string' ? threadId : null;
  const moved =
    threadId === undefined || threadId === null
      ? await moveReadMarker(tx, key, reader, position)
      : await readableThreadRoot(tx, key, reader, threadId);
  if (!moved) return refused(refuseNotFound());
  if (context.session.credentialScope === undefined)
    await closeShownMentions(tx, key, reader, position, thread);
  return applied(null, null, { conversationId });
}

/**
 * The caller's standing read again under the access lock (shared), after
 * every lock wait the write takes: membership first, as the door asks it,
 * then the declaration's grant (none for the reader's own marker), then the
 * recipient is still staff. Nothing, or the refusal the next call would get.
 */
export async function standsNow(
  tx: TenantQuery,
  context: CommandContext,
  recipientId: string | null,
): Promise<CommandRefusal | undefined> {
  const { session, declaration } = context;
  await shareAccessLock(tx);
  if (!(await isStaff(tx, session.personId))) {
    // The door's own answer from here on: access ended where it was (C58).
    return await noMembership(tx, session.loginId);
  }
  if (declaration.authorisedOn !== 'self') {
    const granted = await checkAuthority(tx, subjectsOf(session), {
      collection: declaration.collection,
      action: declaration.action,
      scope: { kind: 'business', id: null },
    });
    if (!granted.ok) return granted.refusal;
  }
  if (recipientId !== null && !(await isStaff(tx, recipientId))) return refuseNotFound();
  return undefined;
}
