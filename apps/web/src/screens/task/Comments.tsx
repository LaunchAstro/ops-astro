// SPDX-License-Identifier: AGPL-3.0-only
//
// The task page's comments: the server's list, and a box to add to it.
//
// **Comments are the server's list, and the screen never adds to it.** A post
// goes out through `task.comment` and the list is reread from `task.read`; a
// screen that appended the comment it had just sent would be drawing a row that
// may never have been stored. The write leaves the task's own revision alone.
//
// **A refused comment is asked once.** There is no grant read anywhere in this
// build, so the box cannot know whether a person holds `comment` before it
// asks. It asks once, quotes the server's own code, and then stops offering a
// control that has already been refused for this reader. The refusal is held
// above the read (`TaskDetail.tsx`), because any reread of the task remounts
// this box, and a closure that lasted only until the next reread would invite
// the same refusal again after an unrelated write.
//
// **A comment whose answer was lost is sent again as the same attempt.** The
// server may have stored it, and `task.comment` leaves the revision alone, so
// only the `operationId` tells the register that the retry of an unchanged box
// is the comment it already has. The retry resends the revision the attempt was
// first sent at, not the one the page now shows: the register compares every
// field but the identity, so a retry carrying a newer revision after a reread
// would be refused `OPERATION_ID_REUSED` rather than replayed. If the first
// attempt was never stored, that old revision is the server's `VERSION_STALE`,
// which the stale path below handles. While the outcome is unknown the words,
// recipients, audience and reply stay locked; Send retries that exact attempt.
// Once a retry is refused, the person may Stop waiting: the attempt is let go
// by its operation id, every box showing it (or coming back still holding it
// after a reread) keeps its words as an unsent draft, and the next Send is a
// new attempt.
//
// **The conversation is three tabs** (MP-4-5, DT-14, DT-21): Internal and
// Client with their counts, and All activity with none. It opens on Internal
// on the page and the panel alike (R41). The tab is the audience: Internal
// posts a note the business reads, Client a client message the client reads,
// and on All the box is closed with a line saying to pick one, so nothing is
// posted to an audience nobody chose. There is no kind to choose, so the
// `system` kind a product writes about itself is never offered. Each tab reads
// in time order. Enter sends; Shift and Enter is a new line.
//
// **What the person typed is held above the read** (`TaskDetail.tsx`), with
// the attempt, because every reread of the task remounts this box. A comment
// refused `VERSION_STALE` rereads the task, keeps the text, and quotes the
// refusal, so the next press goes out against the revision the page now shows.
// `task.comment` leaves the revision alone, so there is nothing to merge.
//
// **A reply is the same box, pointed at one message** (R42). Pressing Reply on
// a message holds its id with the draft; the post then carries `parentId` and
// goes to that message's audience. A reply belongs to the tab it was typed on:
// moving to the other audience's tab drops it, and a message of the other
// audience is never a parent there, so words typed under Internal never reach
// the client by way of a reply. All has no audience of its own, so a reply
// typed there goes where its message is. Reply pressed on a message of the
// other audience opens that message's tab first, unless words typed under
// Internal would go to the client by it. A reply whose message is not on the
// tab is never posted, as a new message or otherwise: the box says why until
// the person opens the message's tab or cancels the reply. The thread itself,
// the pencil and the ×, and the signals are drawn by `Thread.tsx`; an edit or
// a delete goes out through its own command and the task is read again, as a
// post is.

import { useEffect, useRef, useState, type ReactElement } from 'react';
import { CountBadge, TabPanel, TabStrip } from '@launchastro/ui';
import type { OperationsClient } from '../../operations/client.ts';
import type { InternalCommentView } from '../../../../../packages/core-wire/src/index.ts';
import { useCommentCustody } from './comment-custody-context.tsx';
import type { CommentCustody, CommentHold, PendingComment } from './comment-custody.ts';
import { PanelDoorButton, type ConversationTab, type PanelOpener } from './Perspectives.tsx';
import { CommentThread, type RowActions, type RowEdit } from './Thread.tsx';
import { useRowActions } from './row-actions.ts';
import { useCommentsSeen } from './seen-comments.ts';
import type { LinkedMessage } from './linked-message.ts';
import {
  CommentComposer,
  useInternalTaskMentions,
  unavailableMentions,
  sameMentionsOwner,
  type InternalTaskMentionsOwner,
} from './internal-task-mentions.tsx';

export interface CommentsProps {
  readonly focusComment?: { readonly id: string; readonly visit: number } | null | undefined;
  /** The message the page's address names (#4055), gone to once. */
  readonly linked?: LinkedMessage | null | undefined;
  /** Optional authority identity for hosts that reuse a client across grants. */
  readonly grantKey?: string;
  readonly client: OperationsClient;
  /**
   * An internal reader's comments, every field present. The shared projection
   * is drawn by `SharedTaskDetail.tsx`, which never mounts this box.
   */
  readonly comments: readonly InternalCommentView[];
  readonly recordId: string;
  /** The revision the comment is written against. `task.comment` does not move it. */
  readonly revision: number;
  /** An earlier refusal on this reader's authority, which outlives the reread. */
  readonly refusal: string | null;
  readonly onRefused: (because: string) => void;
  readonly onPosted: () => void;
  /** The dock task panel's opener, for the reply door, which hands it the tab showing (MP-4-8). */
  readonly onOpenPanel?: PanelOpener | undefined;
  /**
   * Where this copy is drawn, carried by its ids: the dock task panel's is
   * `panel`, beside the page's in the same document. Absent on the page.
   */
  readonly scope?: string;
  /** The unsent comment, held above the read so a reread keeps it. Null is an empty box. */
  readonly draft: CommentDraft | null;
  readonly onDraft: (next: CommentDraft | null) => void;
  /** The edit open on one of the reader's rows, held above the read the same way. */
  readonly editing: RowEdit | null;
  readonly onEditing: (next: RowEdit | null) => void;
}

/** An unsent comment: the words, the attempt whose outcome is unknown, and a stale refusal. */
export interface CommentDraft {
  readonly mentions?: readonly string[];
  /** Bound when edited here, so a new owner cannot inherit a held draft. */
  readonly owner?: InternalTaskMentionsOwner;
  readonly body: string;
  /** The tab showing, which is also the audience a post goes to. */
  readonly tab: ConversationTab;
  /** The message this is a reply to, or null for a new message. */
  readonly replyTo: string | null;
  readonly pending: PendingComment | null;
  /** The server's `VERSION_STALE`, quoted across the reread it caused. */
  readonly stale: string | null;
}

const EMPTY: CommentDraft = {
  body: '',
  tab: 'internal',
  replyTo: null,
  pending: null,
  stale: null,
};

export type { ConversationTab } from './Perspectives.tsx';

/** What a post from each writable tab is: who may read it, and what it is. */
const POSTS: Readonly<Record<'internal' | 'client', { audience: string; kind: string }>> = {
  internal: { audience: 'internal', kind: 'note' },
  client: { audience: 'client', kind: 'client' },
};

/** A comment whose outcome is not known, held so the retry is the same attempt. */
export type { PendingComment } from './comment-custody.ts';

export function Comments(props: CommentsProps): ReactElement {
  const nextOwner: InternalTaskMentionsOwner = {
    client: props.client,
    recordId: props.recordId,
    ...(props.grantKey === undefined ? {} : { grantKey: props.grantKey }),
  };
  const [held, setHeld] = useState<{
    owner: InternalTaskMentionsOwner;
    generation: number;
    discarded: CommentDraft | null;
  }>(() => ({ owner: nextOwner, generation: 0, discarded: null }));
  if (!sameMentionsOwner(held.owner, nextOwner)) {
    setHeld({ owner: nextOwner, generation: held.generation + 1, discarded: props.draft });
  }
  const draft = props.draft;
  const own =
    draft !== held.discarded &&
    (draft?.owner === undefined || sameMentionsOwner(draft.owner, nextOwner));
  return (
    <OwnedComments
      {...props}
      key={held.generation}
      draft={own ? draft : null}
      onDraft={(next) => props.onDraft(next === null ? null : { ...next, owner: nextOwner })}
    />
  );
}

function OwnedComments(props: CommentsProps): ReactElement {
  const scoped = (id: string): string => (props.scope === undefined ? id : `${props.scope}-${id}`);
  const { custody, hold } = useCommentCustody(props.client, props.grantKey, props.recordId);
  const held = hold.pending;
  const hostDraft = props.draft ?? EMPTY;
  const draft = useCommentDraft(props, held);
  const { body, tab, pending } = draft.current;
  const { section, navigation, setNavigation } = useCommentNavigation(props);
  useCommentsSeen(section, { ...props, tab: navigation === null ? tab : 'all' });
  const { audience, kind, parentId } = draft.intent;
  // `closed` is set when the server has said this reader may not comment. It
  // disables the control rather than merely reporting, so the same refusal is
  // not fetched again on the next press. Only an authority refusal closes the
  // form: a body the server did not like is something the person can fix and
  // try again. A refusal held above the read closes it the same way.
  const busy = hold.busy;
  const closed = (hold.failure?.kind === 'closed' && !hold.uncertain) || props.refusal !== null;
  // On All nobody has said who may read a post, so there is nothing to post,
  // unless it is a reply, which goes where its message is.
  const picking = navigation !== null || (pending === null && tab === 'all' && parentId === null);
  const locked = busy || closed || picking;
  const cleanup = !hold.kept && pending === null;
  // Let go, but its stored copy is still there: the one control clears that copy.
  const letGo = cleanup && hold.answered === 'abandoned';
  const cannotPost =
    busy || (!cleanup && (locked || draft.needsPeople || draft.astray !== undefined));
  const rows = useRowActions(
    props,
    (commentId) => {
      setNavigation(null);
      draft.onReply(commentId);
    },
    draft.people,
  );
  const because = hold.failure?.because ?? props.refusal;
  const form = useRef<HTMLFormElement>(null);
  useCommentSettlement(props, hostDraft, hold, custody);

  const post = (): void => {
    if (cannotPost) return;
    if (!hold.kept && pending === null) {
      custody.cleanup(props.recordId);
      return;
    }
    if (form.current?.reportValidity() === false) return;
    const attempt = pending ?? {
      operationId: props.client.newOperationId(),
      revision: props.revision,
      body,
      audience,
      kind,
      parentId,
      ...(draft.mentions.length === 0 ? {} : { mentions: [...draft.mentions] }),
    };
    // Kept in the box's draft before it goes; a recovered attempt never replaces words there.
    if (hostDraft.pending === null && (held === null || hostDraft.body === ''))
      props.onDraft({ ...draft.current, stale: null, pending: attempt });
    void custody.post(props.recordId, attempt, held === null && hostDraft.pending !== null);
  };

  return (
    <section ref={section} className="sb__sect" data-comments="section">
      {props.scope === undefined ? <CommentsHead count={props.comments.length} /> : null}

      <Conversation
        name={scoped('conversation')}
        comments={props.comments}
        tab={navigation === null ? tab : 'all'}
        actions={rows.actions}
        onTab={(next) => {
          setNavigation(null);
          draft.onTab(next);
        }}
      />
      <RowRefusal because={rows.because} />

      <PostNotices
        because={closed ? null : because}
        stale={draft.current.stale}
        unresolved={
          !busy &&
          pending !== null &&
          (hold.uncertain || (held === null && hostDraft.pending !== null))
        }
        onLetGo={
          busy ||
          held === null ||
          !hold.uncertain ||
          (hold.failure?.kind ?? 'unknown') === 'unknown'
            ? null
            : () => custody.letGo(props.recordId, held.operationId)
        }
      />
      {hold.kept ? null : <RecoveryStorageNote letGo={letGo} answered={pending === null} />}

      <form
        id={scoped('task-comment')}
        className="taskform"
        ref={form}
        onSubmit={(event) => {
          event.preventDefault();
          post();
        }}
      >
        <ReplyNotes draft={draft} />
        <CommentComposer
          enabled={audience === 'internal' && !picking}
          people={draft.people}
          id={scoped('comment-mentions')}
          textboxId={scoped('comment-body')}
          body={body}
          placeholder={
            audience === 'internal'
              ? 'Add an internal note… @mention someone'
              : 'Reply to the client…'
          }
          selected={draft.current.mentions ?? []}
          locked={locked || pending !== null}
          clearLocked={busy || pending !== null}
          onChange={(ids, next) =>
            draft.put({ mentions: ids, ...(next === undefined ? {} : { body: next }) })
          }
          onSend={post}
        />
        {draft.needsPeople ? (
          <p className="card__sub" role="status">
            Selected mentions are unavailable. Wait for the people read or clear mentions before
            posting.
          </p>
        ) : null}
        {picking ? <PickNote /> : null}
        <PostButton busy={busy} letGo={letGo} cleanup={cleanup} disabled={cannotPost} />
        {closed ? <ClosedNote because={because} /> : null}
      </form>
      {props.scope === undefined ? (
        <PanelDoorButton door="reply" tab={tab} onOpenPanel={props.onOpenPanel} />
      ) : null}
    </section>
  );
}

/** Jumping to activity keeps the composer draft and audience in place. */
function useCommentNavigation(props: CommentsProps) {
  const section = useRef<HTMLElement>(null);
  const [navigation, setNavigation] = useState<NonNullable<CommentsProps['focusComment']> | null>(
    null,
  );
  useEffect(() => {
    const next = props.focusComment ?? null;
    if (next !== null) setNavigation(next);
  }, [props.focusComment]);
  useEffect(() => {
    const { linked } = props;
    if (!linked || !props.comments.some((comment) => comment.id === linked.id)) return;
    if (linked.take()) setNavigation({ id: linked.id, visit: 0 });
  }, [props.linked, props.comments]);
  useEffect(() => {
    if (navigation === null) return;
    const target = [
      ...(section.current?.querySelectorAll<HTMLElement>('[data-comment-id]') ?? []),
    ].find((row) => row.dataset['commentId'] === navigation.id);
    target?.setAttribute('tabindex', '-1');
    target?.focus({ preventScroll: true });
    target?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
  }, [navigation, props.comments]);
  return { section, navigation, setNavigation };
}

/**
 * A known answer consumes only this host's submitted draft, including after a
 * reread remount. A box that was away when its held attempt was let go comes
 * back with that operation id while later settlements have moved on: it drops
 * the id and keeps the words as an unsent draft, so Send is a new attempt.
 */
function useCommentSettlement(
  props: CommentsProps,
  hostDraft: CommentDraft,
  hold: CommentHold,
  custody: CommentCustody,
): void {
  const held = hold.pending;
  const away = hostDraft.pending;
  useEffect(() => {
    if (
      away !== null &&
      held?.operationId !== away.operationId &&
      custody.abandoned(away.operationId)
    )
      props.onDraft({ ...hostDraft, pending: null });
  }, [away, held, custody, props, hostDraft]);
  const because = hold.failure?.because ?? props.refusal;
  const observed = useRef(
    !hold.busy && held === null && matchesSubmittedDraft(hostDraft, hold.settled, props.comments)
      ? hold.settlement - 1
      : hold.settlement,
  );
  useEffect(() => {
    if (observed.current === hold.settlement) return;
    observed.current = hold.settlement;
    if (matchesSubmittedDraft(hostDraft, hold.settled, props.comments)) {
      props.onDraft(
        hold.answered === 'ok'
          ? { ...EMPTY, tab: hostDraft.tab }
          : {
              ...hostDraft,
              pending: null,
              stale: hold.answered === 'stale' ? because : null,
            },
      );
    } else if (
      hold.answered === 'abandoned' &&
      hold.settled !== null &&
      hostDraft.pending === null &&
      hostDraft.body === ''
    ) {
      // A box that only showed the shared held attempt (another surface's, or
      // one restored after a reload) keeps its words as an unsent draft.
      props.onDraft({ ...heldDraft(hostDraft, hold.settled), pending: null });
    }
    if (hold.answered === 'closed' && because !== null) props.onRefused(because);
    if (hold.answered === 'ok' || hold.answered === 'stale') props.onPosted();
  }, [hold, props, hostDraft, because]);
}

/** Only the host draft matching the answered envelope is settled by that answer. */
function matchesSubmittedDraft(
  draft: CommentDraft,
  attempt: PendingComment | null,
  comments: readonly InternalCommentView[],
): boolean {
  if (attempt === null) return false;
  const { intent } = commentIntent(draft, comments);
  const mentions = intent.audience === 'internal' ? (draft.mentions ?? []) : [];
  return (
    draft.body === attempt.body &&
    intent.audience === attempt.audience &&
    intent.kind === attempt.kind &&
    intent.parentId === attempt.parentId &&
    JSON.stringify(mentions) === JSON.stringify(attempt.mentions ?? []) &&
    draft.pending?.operationId === attempt.operationId
  );
}

/** A reply names a current parent on this task in the draft's chosen audience. */
function commentIntent(current: CommentDraft, comments: readonly InternalCommentView[]) {
  const { tab, pending } = current;
  const parent = comments.find(
    (comment) =>
      comment.id === current.replyTo &&
      (comment.parent ?? null) === null &&
      (tab === 'all' || comment.audience === tab),
  );
  const tabPost = POSTS[(parent?.audience ?? tab) === 'client' ? 'client' : 'internal'];
  return { parent, intent: pending ?? { ...tabPost, parentId: parent?.id ?? null } };
}

/** Why a reply cannot be posted from here: its message is on the other tab, or gone. */
type Astray = 'internal' | 'client' | 'gone';

/** A reply being written whose message this tab does not hold, which no post may go out for. */
function astrayReply(
  current: CommentDraft,
  parent: InternalCommentView | undefined,
  comments: readonly InternalCommentView[],
): Astray | undefined {
  if (current.pending !== null || current.replyTo === null || parent !== undefined) return;
  const audience = comments.find((comment) => comment.id === current.replyTo)?.audience;
  return audience === 'internal' || audience === 'client' ? audience : 'gone';
}

/**
 * The tab a reply to this message is written on: the message's own, but All
 * stays, and words typed under Internal are never carried to the client.
 */
function replyTab(current: CommentDraft, audience: string | undefined): ConversationTab {
  if (current.tab === 'all') return 'all';
  if (audience === 'internal') return 'internal';
  return audience === 'client' && current.body.trim() === '' ? 'client' : current.tab;
}

/** The box showing a held attempt: its words, audience, reply and recipients. */
function heldDraft(hostDraft: CommentDraft, held: PendingComment): CommentDraft {
  return {
    ...hostDraft,
    body: held.body,
    tab:
      hostDraft.body === held.body
        ? hostDraft.tab
        : held.audience === 'client'
          ? 'client'
          : 'internal',
    replyTo: held.parentId,
    mentions: held.mentions ?? [],
    pending: held,
  };
}

/** The editable draft and the exact held attempt share one audience and recipient vocabulary. */
function useCommentDraft(props: CommentsProps, held: PendingComment | null) {
  const hostDraft = props.draft ?? EMPTY;
  const current: CommentDraft = held === null ? hostDraft : heldDraft(hostDraft, held);
  const { pending } = current;
  const { parent, intent } = commentIntent(current, props.comments);
  const put = (next: Partial<CommentDraft>): void => {
    if (pending !== null) return;
    props.onDraft({ ...current, ...next });
  };
  const onTab = (next: ConversationTab): void => {
    const keeps = parent === undefined || next === 'all' || parent.audience === next;
    put(keeps ? { tab: next } : { tab: next, replyTo: null });
  };
  const onReply = (commentId: string): void => {
    const audience = props.comments.find((comment) => comment.id === commentId)?.audience;
    put({ replyTo: commentId, tab: replyTab(current, audience) });
  };
  const astray = astrayReply(current, parent, props.comments);
  const mentions = intent.audience === 'internal' ? (current.mentions ?? []) : [];
  const people = useInternalTaskMentions({
    client: props.client,
    recordId: props.recordId,
    ...(props.grantKey === undefined ? {} : { grantKey: props.grantKey }),
  });
  const needsPeople = pending === null && unavailableMentions(people, mentions, current.body);
  return { current, intent, parent, astray, put, onTab, onReply, mentions, people, needsPeople };
}

/** On All nobody has said who may read a post. */
/** The recovery copy could not be written or cleared: what that holds back. */
function RecoveryStorageNote(props: {
  readonly letGo: boolean;
  readonly answered: boolean;
}): ReactElement {
  return (
    <p role="status" className="card__sub" data-comment="recovery-storage">
      {props.letGo
        ? 'This change was let go, but this browser could not clear its saved copy yet.'
        : props.answered
          ? 'The answer arrived, but the recovery copy could not be cleared. Retry clears that copy before another comment can be sent.'
          : 'The recovery copy could not be updated. The held attempt stays locked.'}
    </p>
  );
}

/** Send, or the cleanup a recovery copy still owes before the next comment. */
function PostButton(props: {
  readonly busy: boolean;
  readonly letGo: boolean;
  readonly cleanup: boolean;
  readonly disabled: boolean;
}): ReactElement {
  return (
    <button
      className="btn btn--primary"
      type="submit"
      data-comment="post"
      disabled={props.disabled}
    >
      {props.busy
        ? 'Posting…'
        : props.letGo
          ? 'Clear saved copy'
          : props.cleanup
            ? 'Retry recovery cleanup'
            : 'Send'}
    </button>
  );
}

function PickNote(): ReactElement {
  return (
    <p className="card__sub" data-comment="pick">
      Pick Internal or Client to post, so it is clear who may read it.
    </p>
  );
}

/**
 * The server refused the reader's comment: the box stays closed, said in one
 * plain sentence (#2579). The server's words stay on the element for support.
 */
function ClosedNote(props: { readonly because: string | null }): ReactElement {
  return (
    <p
      className="card__sub"
      role="alert"
      data-comment="closed"
      data-refusal={props.because ?? undefined}
    >
      You can't post notes on this task. Ask an administrator if you need to.
    </p>
  );
}

/** Why the last post did not land, or may have. */
function PostNotices(props: {
  readonly because: string | null;
  readonly stale: string | null;
  readonly unresolved: boolean;
  /** Stop waiting, offered once a held unknown's retry was refused. */
  readonly onLetGo: (() => void) | null;
}): ReactElement {
  return (
    <>
      {props.because === null ? null : (
        <p className="field__error" role="alert" data-comment="refusal">
          {props.because}
        </p>
      )}
      {props.stale === null ? null : (
        <div role="alert" data-comment="stale">
          <p className="field__error">{props.stale}</p>
          <p className="card__sub">
            Somebody else moved this task on before your comment was stored, so it was not. The task
            has been read again and your comment is still here: post it again if it still applies.
          </p>
        </div>
      )}
      {props.unresolved ? (
        <p className="card__sub" data-comment="unresolved">
          This comment may already have been stored. Posting again sends the same attempt, so the
          server answers with the original result rather than storing it twice.
        </p>
      ) : null}
      {props.onLetGo === null ? null : (
        <button
          type="button"
          className="btn btn--secondary"
          data-comment="let-go"
          onClick={props.onLetGo}
        >
          Stop waiting for this change
        </button>
      )}
    </>
  );
}

/** Above the box: the message it replies to, and why a reply cannot go out from this tab. */
function ReplyNotes({
  draft,
}: {
  readonly draft: Pick<ReturnType<typeof useCommentDraft>, 'parent' | 'astray' | 'put'>;
}): ReactElement {
  return (
    <>
      {draft.parent === undefined ? null : (
        <ReplyingTo
          body={draft.parent.body}
          onCancel={() => {
            draft.put({ replyTo: null });
          }}
        />
      )}
      {draft.astray === undefined ? null : (
        <ReplyAstray
          to={draft.astray}
          onCancel={() => {
            draft.put({ replyTo: null });
          }}
        />
      )}
    </>
  );
}

/** Which message the box is replying to, and a way out of replying. */
function ReplyingTo(props: { readonly body: string; readonly onCancel: () => void }): ReactElement {
  return (
    <p className="card__sub" data-comment="replying">
      Replying to “{excerpt(props.body)}”{' '}
      <button type="button" className="btn btn--ghost" onClick={props.onCancel}>
        Cancel reply
      </button>
    </p>
  );
}

const ASTRAY_WORDS: Readonly<Record<Astray, string>> = {
  internal: 'The message you are replying to is on Internal. Open that tab to reply to it.',
  client:
    'The message you are replying to is on Client. Open that tab to reply to it: the client will read these words.',
  gone: 'The message you were replying to is no longer here. Cancel the reply to post your words as a new message.',
};

/** A reply that cannot go out from this tab, why, and a way out of replying. */
function ReplyAstray(props: { readonly to: Astray; readonly onCancel: () => void }): ReactElement {
  return (
    <p className="card__sub" role="status" data-comment="reply-astray">
      {ASTRAY_WORDS[props.to]}{' '}
      <button type="button" className="btn btn--ghost" onClick={props.onCancel}>
        Cancel reply
      </button>
    </p>
  );
}

const TAB_WORDS: Readonly<Record<ConversationTab, { label: string; empty: string }>> = {
  internal: { label: 'Internal', empty: 'No internal notes on this task yet.' },
  client: { label: 'Client', empty: 'Nothing has been said to the client on this task yet.' },
  all: { label: 'All activity', empty: 'Nothing has been said on this task yet.' },
};

const TABS: readonly ConversationTab[] = ['internal', 'client', 'all'];

function CommentsHead(props: { readonly count: number }): ReactElement {
  return (
    <div className="sb__sh">
      <span className="sb__k">Comments</span>
      <span className="sbact__meta">{props.count} on this task</span>
    </div>
  );
}

/** An edit or delete on a message, refused: the server's words. */
function RowRefusal(props: { readonly because: string | null }): ReactElement | null {
  return props.because === null ? null : (
    <p className="field__error" role="alert" data-comment="row-refusal">
      {props.because}
    </p>
  );
}

/** The comments a tab shows, oldest first whatever order they arrived in. */
function shownOn(
  tab: ConversationTab,
  comments: CommentsProps['comments'],
): CommentsProps['comments'] {
  const on = tab === 'all' ? comments : comments.filter((comment) => comment.audience === tab);
  return on.toSorted((a, b) => Date.parse(a.posted_at) - Date.parse(b.posted_at));
}

/** The three tabs, and the chosen tab's thread. */
function Conversation(props: {
  readonly name: string;
  readonly comments: CommentsProps['comments'];
  readonly tab: ConversationTab;
  readonly actions: RowActions;
  readonly onTab: (next: ConversationTab) => void;
}): ReactElement {
  const count = (tab: 'internal' | 'client'): number =>
    props.comments.filter((comment) => comment.audience === tab).length;
  return (
    <>
      <TabStrip
        name={props.name}
        label="Who each part of the conversation is with"
        selected={props.tab}
        onSelect={(next) => {
          props.onTab(TABS.find((tab) => tab === next) ?? 'internal');
        }}
        tabs={TABS.map((tab) => ({
          id: tab,
          label: TAB_WORDS[tab].label,
          badge:
            tab === 'all' ? null : (
              <CountBadge count={count(tab)} title={`${count(tab)} on this task`} />
            ),
        }))}
      />
      {TABS.map((tab) => (
        <TabPanel name={props.name} tab={tab} selected={props.tab} key={tab}>
          {/* Only the chosen tab draws its thread: a comment on both Internal
              and All would otherwise be in the page twice. */}
          {tab === props.tab ? (
            <CommentThread
              comments={shownOn(tab, props.comments)}
              empty={TAB_WORDS[tab].empty}
              actions={props.actions}
            />
          ) : null}
        </TabPanel>
      ))}
    </>
  );
}

/** The start of a message, enough to say which one a reply answers. */
function excerpt(body: string): string {
  const line = body.replaceAll(/\s+/gu, ' ').trim();
  return line.length <= 60 ? line : `${line.slice(0, 59)}…`;
}
