// SPDX-License-Identifier: AGPL-3.0-only
//
// #1467: a tab's page note, what the drawer says of its page in context. Only a task's page is read
// (as the server parses it); any other page is said not to be. Each page added is an addition of
// its own, and each question keeps the addition in scope when it was asked. A task's page is only
// being added until an answer to a question asked on that addition cites the page's task: the
// server cites exactly what that call read, so the cite is the proof, and a client's, unreadable or
// gone task is never claimed read. A refusal for its page says the page couldn't be read only when
// it answers a question asked on that addition. So a late answer or refusal for an older page, or an
// earlier addition of the same page, leaves the note of the addition since alone. The drawer is
// given the refusal's words, not its code, so the question each line answers (`after`) comes
// through the store.

import type { AssistantMessage, AssistantPage } from '@launchastro/ui';

/**
 * A task's page, the one kind the server reads: `taskPageRef` in `core-records`, which the browser
 * cannot load. The page note's test holds the two equal.
 */
const TASK_PAGE = /^\/task\/(?<ref>[^/?#]+)$/u;

/** The task a page address or a cite's link names, decoded; null when it names none. */
const taskOf = (address: string): string | null => {
  const ref = TASK_PAGE.exec(address)?.groups?.['ref'];
  if (ref === undefined) return null;
  try {
    return decodeURIComponent(ref);
  } catch {
    return null;
  }
};

export interface Noted {
  /** The page withdrawn for an uncertain start, restored only by that attempt. */
  readonly gave?: AssistantPage | null;
  readonly key: string;
  readonly page: AssistantPage | null;
  readonly messages: readonly AssistantMessage[];
  /** How many pages this tab has had added: each addition is named by the tab and this count. */
  readonly added?: number;
  /** The addition the page in scope is, as `asked` names it. */
  readonly addition?: string | null;
  /** Each question's line id, with the addition in scope when it was asked. */
  readonly asked?: Readonly<Record<string, string | null>>;
  /** The addition whose scope write is known kept: set_scope said kept, or it rode in a start. */
  readonly kept?: string | null;
}

/** Tab `chat` with `page` in scope; a second one replaces the first, and its note with it. */
export const noted = <T extends Noted>(chat: T, page: AssistantPage): T => {
  const added = (chat.added ?? 0) + 1;
  return {
    ...chat,
    page,
    added,
    addition: `${chat.key}#${String(added)}`,
    messages: [
      ...chat.messages.filter((message) => message.id !== 'page'),
      {
        id: 'page',
        role: 'note',
        body: TASK_PAGE.test(page.address)
          ? `Adding ${page.address} to context. It shows as read once an answer cites it.`
          : 'This page can’t be read into context, so nothing on it is sent.',
        cites: [],
      },
    ],
  };
};

const notNote = (line: AssistantMessage): boolean => line.id !== 'page';

/**
 * Tab `chat` with its folded twin's added page when it has none or the twin's is `newer`, so the
 * answers to the questions asked on that page still speak to its note. One page note is kept, the
 * page's own.
 */
export function carried<T extends Noted>(
  chat: T,
  twin: Noted,
  newer: boolean,
): { readonly chat: T; readonly lines: readonly AssistantMessage[] } {
  if (twin.page === null || (chat.page !== null && !newer)) {
    return { chat, lines: chat.page === null ? twin.messages : twin.messages.filter(notNote) };
  }
  const { page, addition = null } = twin;
  const messages = chat.messages.filter(notNote);
  return { chat: { ...chat, page, addition, gave: null, messages }, lines: twin.messages };
}

/** Whether `after` is a question asked on the addition now in scope. */
const onThisAddition = (chat: Noted, after: string | undefined): boolean =>
  after !== undefined && chat.page !== null && chat.asked?.[after] === chat.addition;

/** A task id as a page address may name it, `/task/<uuid>`: the server cites it by its key. */
const TASK_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/**
 * Whether answer `line` cites the task of the page now in scope. A page named by its key is
 * cited by that key. A page named by its id is cited by its key, which the browser cannot look up:
 * any task cite is taken as the page's only once this addition's scope write is known kept, as the
 * question was then answered on this page. With the write lost or unknown, a cite may be the task
 * the conversation had before, so the page stays being added.
 */
const citesPage = (chat: Noted, line: AssistantMessage): boolean => {
  const task = chat.page === null ? null : taskOf(chat.page.address);
  if (line.role !== 'ai' || task === null) return false;
  if (line.cites.some((cite) => taskOf(cite.href) === task)) return true;
  const keptHere = chat.kept !== undefined && chat.kept !== null && chat.kept === chat.addition;
  return TASK_ID.test(task) && keptHere && line.cites.some((cite) => taskOf(cite.href) !== null);
};

/** Tab `chat` with `addition`'s scope write known kept; a later addition is left as it is. */
export const scopeKept = <T extends Noted>(chat: T, addition: string | null | undefined): T =>
  addition === null || addition === undefined || chat.addition !== addition
    ? chat
    : { ...chat, kept: addition };

/** Whether `line` refuses, for its page (`conversation-replies.ts`'s words), a question `after`. */
const refusesPage = (line: AssistantMessage): boolean =>
  line.role === 'failed' && line.body.startsWith('Models are off for');

const UNREAD = 'This page couldn’t be read into context, so nothing on it was sent.';

const READ = (address: string): string =>
  `Read this page into context — every widget on ${address}, and nothing else.`;

/** The page note's words once `line`, answering `after`, lands: null leaves them as they are. */
const noteAfter = (chat: Noted, line: AssistantMessage, after: string | undefined) => {
  if (chat.page === null || !onThisAddition(chat, after)) return null;
  if (citesPage(chat, line)) return READ(chat.page.address);
  return refusesPage(line) ? UNREAD : null;
};

/** Tab `chat` with `line` added, answering the question `after` when it is an answer. */
export const told = <T extends Noted>(chat: T, line: AssistantMessage, after?: string): T => {
  const body = noteAfter(chat, line, after);
  return {
    ...chat,
    ...(line.role === 'user' && {
      asked: { ...chat.asked, [line.id]: chat.page === null ? null : (chat.addition ?? null) },
    }),
    messages: [
      ...(body === null
        ? chat.messages
        : chat.messages.map((each) => (each.id === 'page' ? { ...each, body } : each))),
      line,
    ],
  };
};

/** The question lines tab `chat` has so far: a switch chosen now is marked after them. */
export const askedSoFar = (chat: Noted | undefined): string[] =>
  chat?.messages.filter((one) => one.role === 'user').map((one) => one.id) ?? [];

/**
 * Tab `chat` with its change to `model` marked in the transcript (#2175), once
 * the server kept it, so the lines after it are read as the new model's. It goes
 * before the first question asked since the choice (one not in `earlier`), as
 * that question waited for the switch and went to the new model.
 */
export const switched = <T extends Noted>(
  chat: T,
  model: string,
  earlier: readonly string[],
): T => {
  const since = chat.messages.findIndex((one) => one.role === 'user' && !earlier.includes(one.id));
  const at = since === -1 ? chat.messages.length : since;
  const line: AssistantMessage = {
    id: `model-${String(chat.messages.length)}`,
    role: 'note',
    body: `Switched to ${model}. Questions from here go to it.`,
    cites: [],
  };
  return { ...chat, messages: [...chat.messages.slice(0, at), line, ...chat.messages.slice(at)] };
};

export const GAVE_UP =
  'This page went with the question waiting for its answer. Add it again to ask with it here.';

/** Withdraw the addition until its own uncertain start is recovered. */
export const gaveUp = <T extends Noted>(chat: T): T => ({
  ...chat,
  page: null,
  gave: chat.page,
  messages: chat.messages.map((each) => (each.id === 'page' ? { ...each, body: GAVE_UP } : each)),
});

/** Restore that same addition; only the replay's cite can mark it read. */
export const putBack = <T extends Noted>(chat: T, page: AssistantPage): T => ({
  ...chat,
  page,
  gave: null,
  messages: chat.messages.map((each) =>
    each.id === 'page'
      ? {
          ...each,
          body: TASK_PAGE.test(page.address)
            ? `Adding ${page.address} to context. It shows as read once an answer cites it.`
            : 'This page can’t be read into context, so nothing on it is sent.',
        }
      : each,
  ),
});
