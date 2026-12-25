// SPDX-License-Identifier: AGPL-3.0-only
//
// MP-7-11: the drawer on the real conversation commands.
//
// A tab is started by its first question (`conversation.start`) and each later
// question joins it (`conversation.message`). A rename or a page chosen before
// that first question is held in the tab and goes with the start: the title in
// the start itself, the page by `conversation.set_scope` straight after it.
// After that, a rename and a page go to the conversation in turn, in order.
//
// **One start per tab.** A second question asked while the first is still starting waits for it
// and joins the conversation it made, so a quick second press never opens a second conversation.
// Where that start is refused, the next queued question starts the tab and the rest wait on it.
//
// **Nothing about a client's material is sent** (owner line 72): the drawer
// refuses the question itself while the offer is empty with a reason
// (`modelOffer`), so no command leaves for it. The model picker offers what
// `conversation.models` answers for the selected tab (CS-7.30, `assistant/models.ts`);
// a choice is held in the tab until it starts and sent by `conversation.set_model`
// straight after the start, each later one in turn before the next question (`useModelChoice`).
//
// The agent's answer comes back beside each kept question (AW-03's exchange,
// on AW-01's conversation seam) and is drawn after its question, as text, as it
// is written (`assistant/writing.ts`), then settled.
// Where the deployment answers nothing, or no model may take the question,
// the tab says so in plain words: the server's own, for a refusal.
//
// A started tab links to the conversation's own address (C36), where it stays
// after it is taken out of the tab row. The history reopens it as a tab, and
// started tabs come back after a reload, read again (`assistant/kept.ts`); a
// tab with a question out says it is answering.
//
// AW-04: the allowance line sits above the transcript from the start (`allowance-line.tsx`); a
// reply's plan is a card whose one click is `task.accept_plan` (`assistant/plans.ts`); the Agent
// pane's new attempt opens the drawer through `useAsks`, drafted, unsent, its session's alone.

import { useEffect, useRef, type ReactElement } from 'react';
import { AssistantPanel } from '@launchastro/ui';
import { addPage, ask, asking, fresh, rename, select, takeOut } from '../assistant/chats.ts';
import { entryFor, type EntryPoint } from '../assistant/entries.ts';
import { acceptPlanCard } from '../assistant/accept.ts';
import { keepBaseline, sendProposal, type Baseline } from '../assistant/proposals.ts';
import { usePicks } from '../assistant/picks.ts';
import { useAsks } from '../assistant/asks.ts';
import { useHistoryList, useKeptStore, type KeptStore } from '../assistant/kept.ts';
import { answersTo, type Store } from '../assistant/store.ts';
import {
  keptChoice,
  correctModel,
  type Confirm,
  UNREAD_MODEL,
  useModelChoice,
  useModels,
  type Outcome,
  type Written,
} from '../assistant/models.ts';
import { modelOffer, subjectFor, type Subject } from '../assistant/subject.ts';
import {
  askAgain,
  setScope,
  startWith,
  type Context,
  type Opening,
  type Replays,
  type Sent,
} from '../assistant/first-question.ts';
import { resends } from '../assistant/resend.ts';
import { keptScope } from '../assistant/started.ts';
import { heldTo, pageTo } from '../assistant/unmatched.ts';
import type { OperationsClient } from '../operations/client.ts';
import { settle } from '../records/use-command.ts';
import { pathTo, ROUTES, type RouteId } from '../routes.ts';
import { allowanceFor } from './allowance-line.tsx';
import { besideAllowance, type CorrectionHost } from './correction-card.tsx';

export { KEPT } from '../assistant/first-question.ts';

export interface AssistantViewProps {
  readonly client: OperationsClient;
  readonly route: RouteId;
  /** The address of the page being drawn: what "Add page to context" points at. */
  readonly here: string;
  /** The entry point the drawer was last opened from, if any: asked through the one seam. */
  readonly entry: EntryPoint | null;
  /** Its own close and title; the dock leaves it out, as its panel head closes and names it. */
  readonly onClose?: () => void;
  /** The session it serves: it takes a page's ask (`asks.ts`) only from this one, none without it. */
  readonly grantKey?: string;
  /** On an address no route matches (#3100): no page to add and no new question, resends only. */
  readonly unmatched?: boolean;
}

/** Replies bind to their retained attempt's baseline, before the card appears. */
function boundByAttempt(
  heard: { readonly on: Store; readonly read: Promise<Baseline | null> },
  store: Store,
  question: string,
): { readonly on: Store; readonly read: Promise<Baseline | null> } {
  const answer: Store['answer'] = (at, reply, _after, cites) =>
    store.answer(at, reply, question, cites);
  return { on: { ...heard.on, answer }, read: heard.read };
}

/** Start and correction writers share the same outcome handling. */
function senderFor(
  props: AssistantViewProps,
  store: Store,
  subject: Subject,
  choose: ReturnType<typeof useModelChoice>['choose'],
  replays: Replays,
  turns: Map<string, Promise<string | null>>,
) {
  // A lost answer is 'unknown', never a refusal: the server may have kept the write.
  const report = async (key: string, sent: Sent): Promise<Outcome> => {
    const settled = settle(await sent);
    if (settled.kind !== 'ok') store.line(key, 'failed', settled.because);
    return settled.kind === 'ok' ? 'kept' : settled.kind === 'unknown' ? 'unknown' : 'refused';
  };
  const start = (opening: Omit<Opening, 'subject'>, on: Store): Promise<string | null> =>
    startWith(
      {
        client: props.client,
        store,
        report,
        replays,
        turns,
        model: (key, id, model) => correctModel(choose, report, key, id, model),
      },
      on,
      { ...opening, subject },
    );
  return { report, start };
}

/** Whether `body` is a question tab `key` holds as lost: its resend presents its first request. */
const holdsOf =
  (replays: Replays) =>
  (key: string, body: string): boolean =>
    replays.resent.holds(key, 'conversation.start', body) ||
    replays.resent.holds(key, 'conversation.message', body);

/** The start, the join, and every write after them, each refusal shown in the tab. */
function useSender(
  props: AssistantViewProps,
  store: Store,
  subject: Subject,
  confirm: Confirm,
  choose: ReturnType<typeof useModelChoice>['choose'],
) {
  const starts = useRef(new Map<string, Promise<string | null>>());
  const replays: Replays = {
    resent: useRef(resends<Context>()).current,
    keep: (reply, at) => keepBaseline(props, reply, at),
  };
  const { report, start } = senderFor(props, store, subject, choose, replays, starts.current);
  const scope = (): { readonly kind: 'task'; readonly id: string } | null => {
    const task = store.now().scope.task;
    return subject.kind === 'task' && task !== null ? { kind: 'task', id: task.id } : null;
  };
  const send = async (key: string, body: string): Promise<void> => {
    const chat = store.chat(key);
    if (chat === undefined) return;
    const question = store.line(key, 'user', body);
    // The asking tab's scope, as the question is asked: a tab selected while
    // its task is read changes neither the start nor the card.
    const opening = { chat, body, scope: scope() };
    const { on, read } = boundByAttempt(answersTo(props, store, chat, question), store, question);
    // Each question waits for the tab's writes so far and then its task's
    // read, in the tab's queue, so a model chosen after it lands after it.
    // A tab not yet started joins what its last start made, or starts itself
    // only once that start is refused.
    // Its model is known first: one unread after a lost switch is read back, or it waits unsent.
    let asked = false;
    let baseline: Baseline | null = null;
    let known = true;
    const before = starts.current.get(key) ?? Promise.resolve(chat.conversationId);
    const turn = before.then(async (id) => {
      baseline = await read;
      if (id !== null) known = await confirm(key, id);
      if (id !== null && !replays.resent.holds(key, 'conversation.start', body)) return id;
      asked = true;
      const made = await start({ ...opening, baseline, question }, on);
      return id ?? made;
    });
    starts.current.set(key, turn);
    const conversationId = await turn;
    if (asked || conversationId === null) return;
    if (!known) return void on.line(key, 'failed', UNREAD_MODEL);
    await askAgain(props.client, on, key, { conversationId, body, baseline }, replays);
  };
  return { report, send, holds: holdsOf(replays), starts: starts.current };
}

/** A rename and a page: held in the tab until it starts, then sent after the start, in turn. */
function useWrites(
  props: AssistantViewProps,
  store: Store,
  sender: Pick<ReturnType<typeof useSender>, 'report' | 'starts'>,
  choose: ReturnType<typeof useModelChoice>['choose'],
): {
  readonly rename: (key: string, title: string) => void;
  readonly addPage: (key: string) => void;
  readonly chooseModel: (key: string, model: string) => void;
} {
  const written: Written = (key, write, after) => {
    // A tab kept or reopened was started elsewhere: its conversation is known.
    const known = Promise.resolve(store.chat(key)?.conversationId ?? null);
    const turn = (sender.starts.get(key) ?? known).then(async (id) => {
      const outcome = id === null ? 'held' : await sender.report(key, write(id));
      await after?.(outcome, id);
      return id;
    });
    sender.starts.set(key, turn);
  };
  return {
    rename: (key, title) => {
      store.update((current) => rename(current, key, title));
      const kept = store.chat(key)?.title ?? title;
      written(key, (conversationId) =>
        props.client.mutate('conversation.rename', { conversationId, title: kept }),
      );
    },
    addPage: (key) => {
      const page = { address: props.here, shows: ROUTES[props.route].title };
      store.update((current) => addPage(current, key, page));
      const addition = store.chat(key)?.addition;
      written(
        key,
        (conversationId) => setScope(props.client, conversationId, page),
        (outcome) => {
          if (outcome === 'kept') store.update((current) => keptScope(current, key, addition));
          return Promise.resolve();
        },
      );
    },
    chooseModel: (key, model) => choose(key, model, written),
  };
}

/** The send, with the tab answering while its question is out; a kept tab's read lands first. */
const answering =
  (store: KeptStore, send: (key: string, body: string) => Promise<void>) =>
  async (key: string, body: string): Promise<void> => {
    store.update((current) => asking(current, key, 1));
    try {
      await store.settled(key);
      await send(key, body);
    } finally {
      store.update((current) => asking(current, key, -1));
    }
  };

export function AssistantView(props: AssistantViewProps & CorrectionHost): ReactElement {
  const store = useKeptStore(props.client, props.grantKey);
  const { state, update } = store;
  useEffect(() => {
    const made = props.entry === null ? null : entryFor(props.entry);
    if (made !== null) update((current) => ask(current, made));
    // The store's `update` is a fresh function each render and changes nothing
    // the ask reads; only a new entry is a new ask.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [props.entry]);
  useAsks(props.grantKey, (asked) => update((current) => ask(current, asked)));
  const subject = subjectFor({ route: props.route, ...state.scope });
  const choices = useModelChoice(props.client, store);
  const sender = useSender(props, store, subject, choices.confirm, choices.choose);
  const writes = useWrites(props, store, sender, choices.choose);
  const chat = state.chats.find((each) => each.key === state.selected);
  const opened = chat?.conversationId ?? null;
  const { models, chosen } = useModels(props.client, opened);
  return (
    <AssistantPanel
      subject={subject}
      chats={keptChoice(state.chats, chat, chosen)}
      selected={state.selected}
      offer={modelOffer(subject, models, null)}
      address={
        opened === null ? null : pathTo('agency:agent-conversation', { conversation: opened })
      }
      citation={state.citation}
      allowance={besideAllowance(allowanceFor(props.client, chat), props)}
      draft={state.draft}
      answering={(state.answering[state.selected] ?? 0) > 0}
      history={useHistoryList(props.client, store)}
      onSelect={(key) => {
        update((current) => select(current, key));
      }}
      onRename={writes.rename}
      onTakeOut={(key) => {
        update((current) => takeOut(current, key));
      }}
      onNew={() => void update(fresh)}
      onModel={writes.chooseModel}
      onAddPage={pageTo(props.unmatched === true, store, writes.addPage)}
      onSend={heldTo(props.unmatched === true, store, sender, answering(store, sender.send))}
      onAccept={(key, id) => void acceptPlanCard(props, store, { key, id })}
      onPropose={(key, id) => void sendProposal(props, store, { key, id })}
      onPick={usePicks(props, store)}
      onClose={props.onClose}
    />
  );
}
