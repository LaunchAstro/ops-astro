// SPDX-License-Identifier: AGPL-3.0-only
//
// MP-7-11: the drawer's open conversations and the ask seam.
//
// Pure moves over the drawer's session state, so each is tested without a
// document. A tab is a conversation the person has open; one with no
// `conversationId` has not been started, because a conversation begins with its
// first message (`conversation.start`), and nothing is stored before that.
//
// **The ask seam** is one move, `ask`: an entry names the widget it came from,
// the drafted question and the scope. It opens a fresh tab, drafts the
// question, and cites the widget; a second ask replaces the first citation
// rather than adding to it. A direct open from the edge tab (`openDirect`)
// carries the route's standing scope only, with no citation and no draft.
// Which panels are open is the dock's (the gesture law, MP-3-4); this file
// never opens anything.

import type {
  AssistantChat,
  AssistantCitation,
  AssistantMessage,
  AssistantPage,
  PlanCardState,
} from '@launchastro/ui';
import { noted, switched, told, type Noted } from './page-note.ts';
import type { ScopeInput } from './subject.ts';

export type StandingScope = Pick<ScopeInput, 'client' | 'task'>;

export interface Chat extends AssistantChat, Noted {
  readonly conversationId: string | null;
  /** The scope this conversation was asked under: selecting it brings it back. */
  readonly scope: StandingScope;
  /** A kept tab whose first read is out and whose title the person has not set. */
  readonly reading?: boolean;
  /** A kept conversation's task, from its read: what a proposal's edit applies to. */
  readonly taskId?: string | null;
}

export interface AssistantState {
  readonly chats: readonly Chat[];
  readonly selected: string;
  /** The next tab's number, so two tabs never share one. */
  readonly next: number;
  readonly citation: AssistantCitation | null;
  readonly draft: string;
  /** The selected conversation's scope; none means the route's own. */
  readonly scope: StandingScope;
  /** Each tab's questions still out, by key: a tab with one out is answering. */
  readonly answering: Readonly<Record<string, number>>;
  /** A tab folded into another (`started`), by key: what still lands for it lands there. */
  readonly folded: Readonly<Record<string, string>>;
}

export interface AskEntry {
  /** The register row the entry point is (AG-K7, CL-M03 and the rest). */
  readonly row: string;
  readonly widget: { readonly id: string; readonly label: string };
  readonly question: string;
  readonly scope: StandingScope;
}

export const TAB_TITLE_LIMIT = 40;

const NO_SCOPE: StandingScope = { client: null, task: null };

const blank = (number: number, messages: Chat['messages'], scope: StandingScope): Chat => ({
  key: `chat-${number}`,
  conversationId: null,
  title: `Chat ${number}`,
  model: null,
  page: null,
  messages,
  scope,
});

export const initial = (): AssistantState => ({
  chats: [blank(1, [], NO_SCOPE)],
  selected: 'chat-1',
  next: 2,
  citation: null,
  draft: '',
  scope: NO_SCOPE,
  answering: {},
  folded: {},
});

export function fresh(state: AssistantState): AssistantState {
  // A new tab is a blank chat: nothing carried over, and no note saying so.
  const chat = blank(state.next, [], state.scope);
  return {
    ...state,
    chats: [...state.chats, chat],
    selected: chat.key,
    next: state.next + 1,
    citation: null,
    draft: '',
  };
}

const has = (state: AssistantState, key: string): boolean =>
  state.chats.some((chat) => chat.key === key);

function change(state: AssistantState, key: string, edit: (chat: Chat) => Chat): AssistantState {
  if (!has(state, key)) return state;
  return { ...state, chats: state.chats.map((chat) => (chat.key === key ? edit(chat) : chat)) };
}

/**
 * The tab `key` selected, with the scope its conversation was asked under. A
 * drafted question and its citation belong to the tab they were drafted in, so
 * another tab starts with neither: a client's words never reach a tab of
 * another scope.
 */
function selecting(state: AssistantState, key: string): AssistantState {
  const scope = state.chats.find((chat) => chat.key === key)?.scope ?? NO_SCOPE;
  if (key === state.selected) return { ...state, scope };
  return { ...state, selected: key, scope, draft: '', citation: null };
}

export const select = (state: AssistantState, key: string): AssistantState =>
  has(state, key) && state.selected !== key ? selecting(state, key) : state;

export function rename(state: AssistantState, key: string, title: string): AssistantState {
  const trimmed = title.trim().slice(0, TAB_TITLE_LIMIT);
  if (trimmed === '') return state;
  return change(state, key, (chat) => ({ ...chat, title: trimmed, reading: false }));
}

export function takeOut(state: AssistantState, key: string): AssistantState {
  const at = state.chats.findIndex((chat) => chat.key === key);
  if (at === -1) return state;
  const chats = state.chats.filter((chat) => chat.key !== key);
  if (chats.length === 0) return fresh({ ...state, chats });
  if (state.selected !== key) return { ...state, chats };
  return selecting({ ...state, chats }, chats[Math.max(0, at - 1)]?.key ?? '');
}

export const chooseModel = (state: AssistantState, key: string, model: Chat['model']) =>
  change(state, key, (chat) => ({ ...chat, model }));

/** Whether choosing `model` changes the model of a tab that has asked already (#2175). */
export const switching = (chat: Chat | undefined, model: string): boolean =>
  chat !== undefined && chat.model !== model && chat.messages.some((one) => one.role === 'user');

/** A kept change of model after the first question, marked before any asked since (#2175). */
export const markSwitch = (state: AssistantState, key: string, model: string, since: string[]) =>
  change(state, key, (chat) => switched(chat, model, since));

/** The page in scope; a second one replaces the first, and its note with it (`page-note.ts`). */
export const addPage = (state: AssistantState, key: string, page: AssistantPage): AssistantState =>
  change(state, key, (chat) => noted(chat, page));

export function ask(state: AssistantState, entry: AskEntry): AssistantState {
  const question = entry.question.trim();
  if (question === '' || entry.widget.id === '' || entry.widget.label.trim() === '') return state;
  return {
    ...fresh({ ...state, scope: entry.scope }),
    citation: { row: entry.row, id: entry.widget.id, label: entry.widget.label },
    draft: question,
  };
}

export const openDirect = (state: AssistantState): AssistantState => ({
  ...state,
  citation: null,
  draft: '',
  scope: NO_SCOPE,
  answering: {},
});

/** A line added to a tab's transcript, answering the question `after` (`page-note.ts`). */
export const said = (
  state: AssistantState,
  key: string,
  line: AssistantMessage,
  after?: string,
): AssistantState => change(state, key, (chat) => told(chat, line, after));

/** A line `conversation.read` gave a tab carries this before the server's id. */
export const READ_LINE = 'kept-';

/** The tab a line for `key` lands in: `key`, or the tab it was folded into. */
export const keyIn = (state: AssistantState, key: string): string => state.folded[key] ?? key;

const staled = (plan: NonNullable<AssistantMessage['plan']>): PlanCardState =>
  plan.state === 'unknown' ? 'unknown' : 'stale';

/** The cards plan version `version` replaces: every one not approved. */
export const replaced = (
  messages: readonly AssistantMessage[],
  version: number,
): AssistantMessage[] =>
  messages.map((each) =>
    each.plan !== undefined && each.plan.state !== 'approved'
      ? { ...each, plan: { ...each.plan, state: staled(each.plan), replacedBy: version } }
      : each,
  );

/**
 * A live tab's first question started its conversation; a closed tab takes nothing.
 * Its reopened twin folds into it, so the conversation is never open twice.
 * Read lines repeat the first question already here. Later lines follow, each
 * plan version replacing older ones; questions still out and lines on their
 * way to the twin belong to this tab.
 */
export function started(
  state: AssistantState,
  key: string,
  conversationId: string,
): AssistantState {
  if (!has(state, key)) return state;
  const twin = state.chats.find(
    (chat) => chat.key !== key && chat.conversationId === conversationId,
  );
  const since = twin?.messages.filter((message) => !message.id.startsWith(READ_LINE)) ?? [];
  const single =
    twin === undefined
      ? state
      : {
          ...state,
          chats: state.chats.filter((chat) => chat !== twin),
          folded: { ...state.folded, [twin.key]: key },
          answering: {
            ...state.answering,
            [twin.key]: 0,
            [key]: (state.answering[key] ?? 0) + (state.answering[twin.key] ?? 0),
          },
        };
  const chosen =
    twin !== undefined && state.selected === twin.key ? selecting(single, key) : single;
  return change(chosen, key, (chat) => ({
    ...chat,
    // A twin's added page comes with it when this tab has none, so the answers to the questions
    // asked on it still speak to that page's note (`page-note.ts`).
    ...(chat.page === null &&
      twin !== undefined &&
      twin.page !== null && { page: twin.page, addition: twin.addition ?? null }),
    conversationId,
    asked: { ...twin?.asked, ...chat.asked },
    messages: since.reduce<readonly AssistantMessage[]>(
      (lines, line) => [
        ...(line.plan === undefined ? lines : replaced(lines, line.plan.version)),
        line,
      ],
      chat.messages,
    ),
  }));
}

/** A question for tab `key` (or the tab it was folded into) went out (+1) or came back (-1). */
export function asking(state: AssistantState, key: string, by: 1 | -1): AssistantState {
  const into = keyIn(state, key);
  return {
    ...state,
    answering: { ...state.answering, [into]: Math.max(0, (state.answering[into] ?? 0) + by) },
  };
}

/** A conversation as `conversation.read` gave it, or `reading` while its read is out. */
export type Reopened = Pick<Chat, 'title' | 'messages' | 'reading' | 'taskId'> & {
  readonly conversationId: string;
};

/**
 * Tabs for conversations kept or reopened (CS-7.33, C36): a conversation
 * already open is selected, never opened twice; the rest open after the tabs
 * there are, the last one selected.
 */
export function reopened(
  state: AssistantState,
  conversations: readonly Reopened[],
): AssistantState {
  let next = state;
  for (const one of conversations) {
    const open = next.chats.find((chat) => chat.conversationId === one.conversationId);
    if (open !== undefined) {
      next = selecting(next, open.key);
      continue;
    }
    const chat = { ...blank(next.next, one.messages, NO_SCOPE), ...one, key: `chat-${next.next}` };
    next = selecting({ ...next, chats: [...next.chats, chat], next: next.next + 1 }, chat.key);
  }
  return next;
}

/**
 * Kept tab `key`'s read, ahead of any line added since; its title only while the
 * tab is `reading`, so a rename made meanwhile stands. A closed tab takes nothing.
 */
export const transcript = (
  state: AssistantState,
  key: string,
  read: Pick<Chat, 'messages' | 'taskId'> & { readonly title?: string },
): AssistantState =>
  change(state, key, (chat) => ({
    ...chat,
    title: chat.reading === true ? (read.title ?? chat.title) : chat.title,
    taskId: read.taskId ?? chat.taskId ?? null,
    reading: false,
    messages: [...read.messages, ...chat.messages],
  }));
