// SPDX-License-Identifier: AGPL-3.0-only
//
// Which records a served read handed out, for the read volume alert (#3999).
// `recordsIn` (`../records-in.ts`) says how many, for the agents' limits, and
// stays as it is; this says which, so a record handed out twice is one.
//
// Every declared read stands in the table: with its kind (`read-kinds.ts`) and
// where its answer carries its records' ids, or as left out with the reason. A
// new read is a type error until it stands here too. The kind comes from the
// route's own name and the ids from the answer the server gave, never from
// what the caller sent.

import type { ReadName } from '../../../packages/core-commands/src/index.ts';
import { recordsIn } from '../records-in.ts';
import type { ReadKindName } from './read-kinds.ts';

/** What a read handed out: its kind, the ids found, and how many records in all. */
export interface RecordsRead {
  readonly what: ReadKindName;
  readonly records: readonly string[];
  /** A record without an id is in here alone, and counts as a different one each time. */
  readonly items: number;
}

type Placed =
  /** The records stand under the first of these names the answer has, one or a list, each with `id`. */
  | { readonly kind: ReadKindName; readonly under: readonly string[]; readonly id: string }
  /** A short list whose kind has no line: how many is all that is kept. */
  | { readonly kind: 'other-list' }
  | { readonly leftOut: string };

const OTHER_LIST = { kind: 'other-list' } as const;
const OWN = { leftOut: 'The caller’s own work and settings, and nobody else’s.' } as const;
const SETTINGS = { leftOut: 'The business’s own set-up, with no client’s record in it.' } as const;
const NAMES = { leftOut: 'Names to choose from, with no record behind them.' } as const;
const ONE_TASKS_WORK = {
  leftOut: 'The work on one task, asked for by that task. #3999 judges it next.',
} as const;
const NEXT = { leftOut: '#3999 judges it next: it needs a kind and a line of its own.' } as const;

export const READS: { readonly [K in ReadName]: Placed } = {
  // The answers of one client.
  'questionnaire.get': { kind: 'questionnaire-answers', under: ['questionnaire'], id: 'clientId' },
  'questionnaire.handoff': { kind: 'questionnaire-answers', under: ['handoff'], id: 'clientId' },
  'record.get': { kind: 'client-record', under: ['record'], id: 'recordId' },
  'client.list': { kind: 'client-list', under: ['clients'], id: 'clientId' },
  'client.board': { kind: 'client-list', under: ['clients'], id: 'clientId' },
  'docs.page': { kind: 'docs-page', under: ['document'], id: 'id' },
  // A task whole, as it is shared, or at a level of detail.
  'task.read': { kind: 'task', under: ['task', 'sharedTask', 'view'], id: 'id' },
  // A board whole, or one page of it.
  'task.board': { kind: 'task-list', under: ['tasks', 'page'], id: 'id' },
  'task.todos': { kind: 'task-list', under: ['todos'], id: 'id' },
  'task.search': { kind: 'task-list', under: ['hits'], id: 'id' },
  'task.queue': { kind: 'task-list', under: ['queue'], id: 'taskId' },

  'person.list': OTHER_LIST,
  'invitation.list': OTHER_LIST,
  'connection.fleet': OTHER_LIST,
  'connection.signal': OTHER_LIST,
  'finance.agent_costs': OTHER_LIST,
  'finance.skill_costs': OTHER_LIST,
  'map.view': OTHER_LIST,
  'map.frontier': OTHER_LIST,

  'docs.tree': { leftOut: 'Titles only, and one page of it shows them all.' },
  'map.list': { leftOut: 'Titles only, and one page of it shows them all.' },
  'inbox.count': { leftOut: 'A number, not a record.' },

  'session.capabilities': OWN,
  'session.person': OWN,
  'session.portal': OWN,
  'preference.read': OWN,
  'time.running': OWN,
  'time.mine': OWN,
  'agent.mine': OWN,
  'inbox.read': OWN,
  'conversation.list': OWN,
  'conversation.allowance': OWN,
  'conversation.models': OWN,

  'team.list': NAMES,
  'tag.list': NAMES,
  'service.list': NAMES,
  'client_tag.list': NAMES,
  'task.mentionable': NAMES,

  'settings.read': SETTINGS,
  'preset.plan': SETTINGS,
  'secret.list': SETTINGS,
  'credential.list': SETTINGS,
  'automation.registry': SETTINGS,
  'automation.history': SETTINGS,
  'operations.read': { leftOut: 'How the installation runs, for whoever runs it.' },
  'privacy.draft_breach_notices': { leftOut: 'Drafts for the people the caller names itself.' },

  'task.execution': ONE_TASKS_WORK,
  'task.receipt': ONE_TASKS_WORK,
  'trace.read': ONE_TASKS_WORK,
  'definition.attribution': ONE_TASKS_WORK,

  'reference.list': NEXT,
  'reference.sign_read': NEXT,
  'client_login.get': NEXT,
  'client.ai_permission': NEXT,
  'access.read': NEXT,
  'connection.graduation': NEXT,
  'conversation.read': NEXT,
  'chat.conversations': NEXT,
  'chat.channels': NEXT,
  'chat.messages': NEXT,
  'inbox.unattended': NEXT,
  'gate.pending': NEXT,
  'task.bin': NEXT,
  'task.ledger': NEXT,
  'review.read': NEXT,
  'review.list': NEXT,
  'review.picture': NEXT,
  'live_correction.read': NEXT,
  'live_correction.list': NEXT,
  'live_correction.receipts': NEXT,
};

/** The records under the first of `names` the answer has; none when it has none of them. */
function recordsUnder(answer: object, names: readonly string[]): readonly unknown[] {
  const fields = answer as Readonly<Record<string, unknown>>;
  const held = names.map((name) => fields[name]).find((value) => value !== undefined);
  if (held === undefined || held === null) return [];
  return Array.isArray(held) ? held : [held];
}

/** What `name` handed out when it was served: nothing for a command, a read left out or an empty answer. */
export function recordsRead(name: string, answer: object): RecordsRead | undefined {
  const read = Object.hasOwn(READS, name) ? READS[name as ReadName] : undefined;
  if (read === undefined || 'leftOut' in read) return undefined;
  if (!('under' in read)) {
    const items = recordsIn(answer);
    return items === 0 ? undefined : { what: read.kind, records: [], items };
  }
  const handed = recordsUnder(answer, read.under);
  if (handed.length === 0) return undefined;
  const ids = handed.map((one) => (one as Readonly<Record<string, unknown>> | null)?.[read.id]);
  const records = ids.filter((id): id is string => typeof id === 'string');
  return { what: read.kind, records, items: handed.length };
}
