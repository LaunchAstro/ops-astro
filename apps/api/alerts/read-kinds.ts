// SPDX-License-Identifier: AGPL-3.0-only
//
// The kinds of read the read volume alert tells apart (#3999), each with its
// line: how many different records of that kind one caller may be handed within
// an hour before the alert is raised. The same record a thousand times is one.
//
// The numbers stand here and nowhere else, each beside the stock it was chosen
// for. They are judgements, not measurements: look at one again once its stock
// has more than doubled. A kind with no line raises nothing, and says why.
//
// The names are the fixed list `ops.api_events.what` takes (20261226010000).

export type ReadKindName =
  | 'questionnaire-answers'
  | 'client-record'
  | 'client-list'
  | 'docs-page'
  | 'task'
  | 'task-list'
  | 'other-list';

export interface ReadKind {
  /** Different records within the window that raise the alert; null raises nothing. */
  readonly line: number | null;
  /** The stock the line was chosen for, or why there is none. */
  readonly why: string;
}

export const READ_KINDS: Readonly<Record<ReadKindName, ReadKind>> = {
  'questionnaire-answers': {
    line: 3,
    why: 'Chosen for a small client book. The answers are the clients’ own words, and one or two clients within an hour is work. A client’s record page shows that client’s answers too, so opening three of them can raise it.',
  },
  'client-record': {
    line: 5,
    why: 'Chosen for a small client book, above what an ordinary morning opens.',
  },
  'client-list': {
    line: null,
    why: 'One page shows every client the caller reaches, so a page and a copy look alike.',
  },
  'docs-page': { line: null, why: 'Its line comes with the second pull request of #3999.' },
  task: { line: null, why: 'Its line comes with the second pull request of #3999.' },
  'task-list': {
    line: null,
    why: 'One page hands out most of the open tasks, so a page and a copy look alike.',
  },
  'other-list': {
    line: null,
    why: 'People, runs, connections, invitations and maps: short lists with no client’s words in them. #3999 judges them one by one.',
  },
};

export const isReadKind = (name: unknown): name is ReadKindName =>
  typeof name === 'string' && Object.hasOwn(READ_KINDS, name);
