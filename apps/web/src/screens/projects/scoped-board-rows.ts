// SPDX-License-Identifier: AGPL-3.0-only
import type {
  ClientListResult,
  PersonListResult,
  TaskBoardResult,
} from '../../../../../packages/core-wire/src/index.ts';
import type { ReadState } from '../../data/authorised-read.ts';
import type { TreeTask } from '../projects-row.ts';
import { dropsAnswer } from '../../data/read-breaks.ts';
import type { BoardAddress } from './scoped-board.ts';
import type { Vocabulary } from '../todos/typed-scope.ts';
import { readingOf, scoped, type Chip } from '../todos/todo-list.ts';
export function boardScopeChips(
  scope: BoardAddress,
  vocabulary: Vocabulary,
): readonly Chip[] | null {
  if (vocabulary.pending) return null;
  const chips: Chip[] = [...scope.filters];
  if (scope.person !== undefined) {
    const person = vocabulary.people.find((each) => each.personId === scope.person);
    if (person === undefined) return null;
    chips.push({ kind: 'person', value: person.personId, name: person.name });
  }
  if (scope.client !== undefined) {
    const client = vocabulary.clients.find((each) => each.clientId === scope.client);
    if (client === undefined) return null;
    chips.push({ kind: 'client', value: client.clientId, name: client.name });
  }
  if (scope.route !== undefined) chips.push({ kind: 'route', value: scope.route });
  return chips;
}

/** A person list answer that breaks a person-scoped board's admission: refused, out, or without its person. */
export const personBreaks =
  (scope: BoardAddress) =>
  (state: ReadState<PersonListResult>): boolean =>
    dropsAnswer(state) ||
    (scope.person !== undefined &&
      (state.outcome === 'ready' || state.outcome === 'empty') &&
      !(state.value.persons ?? []).some((one) => one.personId === scope.person));

/** A client list answer that breaks a client-scoped board's admission: refused, out, or without its client. */
export const clientBreaks =
  (scope: BoardAddress) =>
  (state: ReadState<ClientListResult>): boolean =>
    dropsAnswer(state) ||
    (scope.client !== undefined &&
      state.outcome === 'ready' &&
      !(state.value.clients ?? []).some((one) => one.clientId === scope.client));

interface OwnedVocabulary<T> {
  readonly own: boolean;
  readonly state: ReadState<T>;
}
export function boardAdmission(
  scope: BoardAddress,
  state: ReadState<TaskBoardResult>,
  people: OwnedVocabulary<PersonListResult>,
  reached: OwnedVocabulary<ClientListResult>,
) {
  const scopedView =
    scope.kind === 'aggregate' ||
    scope.person !== undefined ||
    scope.client !== undefined ||
    scope.route !== undefined ||
    scope.filters.length > 0 ||
    scope.focus !== null;
  const personRequired = scope.person !== undefined;
  const vocabulary = {
    pending:
      (personRequired && (!people.own || people.state.outcome === 'loading')) ||
      !reached.own ||
      reached.state.outcome === 'loading',
    people: people.state.outcome === 'ready' ? people.state.value.persons : [],
    clients: reached.state.outcome === 'ready' ? reached.state.value.clients : [],
  };
  const chips = scopedView ? boardScopeChips(scope, vocabulary) : [];
  const answer = state.outcome === 'loading' ? state.previous : state.value;
  const vocabularyFailed =
    (personRequired && people.state.outcome === 'unavailable') ||
    reached.state.outcome === 'unavailable';
  const denied =
    state.outcome === 'denied' ||
    (scopedView &&
      ((personRequired && people.state.outcome === 'denied') ||
        reached.state.outcome === 'denied' ||
        (!vocabulary.pending && !vocabularyFailed && chips === null)));
  const admitted =
    answer !== null &&
    !denied &&
    (!scopedView ||
      (chips !== null &&
        !vocabularyFailed &&
        (state.outcome === 'ready' || state.outcome === 'empty') &&
        (!personRequired || people.own) &&
        reached.own));
  return { scopedView, personRequired, chips, answer, denied, admitted };
}

export function scopedBoardRows(
  tasks: readonly TreeTask[],
  scope: BoardAddress,
  chips: readonly Chip[],
  today: string,
): readonly TreeTask[] {
  const needsEvidence =
    chips.some((chip) => chip.kind !== 'person' && chip.kind !== 'client') || scope.focus !== null;
  const kept = tasks.filter((task) => {
    if (task.context === true) return false;
    if (scope.client !== undefined && task.client?.clientId !== scope.client) return false;
    if (task.todo === undefined)
      return (
        !needsEvidence && (scope.person === undefined || task.assignee?.personId === scope.person)
      );
    return scoped([{ ...task, ...task.todo }], chips, scope.focus, today).length === 1;
  });
  return kept.length === tasks.length ? tasks : withTree(tasks, kept);
}

/**
 * The kept rows with the tree around them: every parent above one, as
 * context, so a kept subtask still shows under its parent, and every
 * subtask under one, for its parent's arrow.
 */
function withTree(tasks: readonly TreeTask[], kept: readonly TreeTask[]): readonly TreeTask[] {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const keptIds = new Set(kept.map((task) => task.id));
  const above = new Set<string>();
  for (const task of kept) {
    for (let up = task.parent; up !== undefined && !above.has(up); up = byId.get(up)?.parent)
      above.add(up);
  }
  const below = new Set<string>();
  const under = (task: TreeTask): boolean => {
    let up = task.parent;
    for (let seen = 0; up !== undefined && seen < tasks.length; seen += 1) {
      if (keptIds.has(up)) return true;
      up = byId.get(up)?.parent;
    }
    return false;
  };
  for (const task of tasks) if (!keptIds.has(task.id) && under(task)) below.add(task.id);
  return tasks.flatMap((task): TreeTask[] => {
    if (keptIds.has(task.id) || below.has(task.id)) return [task];
    return above.has(task.id) ? [{ ...task, context: true }] : [];
  });
}
export function revealedBoardQuery(
  query: string,
  rows: readonly TreeTask[],
  target: string | undefined,
): string {
  if (target === undefined || !rows.some((task) => task.id === target || task.key === target))
    return query;
  const p = new URLSearchParams(query);
  p.delete('q');
  p.delete('mode');
  p.set('f', '');
  return p.toString();
}
export const boardReading = (
  scope: BoardAddress,
  chips: readonly Chip[],
  rows: readonly TreeTask[],
): string | null =>
  readingOf(chips, rows.some((task) => task.key === scope.focus) ? scope.focus : null);
