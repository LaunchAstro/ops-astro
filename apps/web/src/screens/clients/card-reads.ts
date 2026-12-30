// SPDX-License-Identifier: AGPL-3.0-only
//
// The client card's reads beside `record.get`, each on its own, so one that is
// refused leaves the rest of the card drawn:
//
// - The client's open work: `task.todos` scoped to the client (MP-7-2), every
//   open task under it, whoever holds it, soonest due first. Its length is the
//   Tasks route card's count and its first dated task is Next up. A reader
//   held to some records is refused it, and the card then shows no count and
//   no Next up, never a made-up zero. It is read again on the board's
//   signals and every 30 seconds while the tab shows (#3356), and keeps its last answer drawn while it reads again.
// - Whether the reader holds `billing:manage` (`session.capabilities`), which
//   draws the Xero contact id under More details. This is what the card
//   shows, not who may read: `record.get` sends the id to every internal
//   reader the client is reached by (director, 8 December 2026).
// - The industries the book's clients already have (`client.list`), offered
//   as Industry is typed, so one industry is spelt one way.
// - The team (`team.list`), naming the owner; a reader refused the list sees
//   ids as "a former team member", and is not asked again (#3998).

import type {
  CapabilitiesResult,
  ClientListResult,
  TaskTodosResult,
  TeamListResult,
  TeamMemberView,
  TodoView,
} from '../../../../../packages/core-wire/src/index.ts';
import { BOARD } from '../../data/board-live.ts';
import { useRead } from '../../data/use-read.ts';
import { useLiveRefresh } from '../../data/live-refresh.ts';
import type { OperationsClient } from '../../operations/client.ts';
import { useRereadOn } from '../task/reread-on.ts';
import { industriesOf, nextUp } from './card-facts.ts';
import { refusedReader } from './questionnaire-parts.tsx';

export interface ClientWork {
  /** How many open tasks are under the client; null while unread or refused. */
  readonly open: number | null;
  /** The open task due soonest, or null for none dated (or unread). */
  readonly next: TodoView | null;
  /** The read answered: an empty Next up then means no dated task. */
  readonly known: boolean;
}

export function useClientWork(
  client: OperationsClient,
  grantKey: string,
  clientId: string,
  changes: number,
): ClientWork {
  const { state, refresh } = useRead<TaskTodosResult>({
    grantKey,
    run: async () => await client.read<TaskTodosResult>('task.todos', { client: clientId }),
    deps: [client, clientId],
  });
  // A write on the card reads the tasks again, with the count drawn until the answer (#3931).
  useRereadOn(changes, refresh);
  // A reader refused the tasks is not asked again; "too busy" passes, so it is (`record-state.tsx`).
  useLiveRefresh(client, grantKey, BOARD, refresh, !refusedReader(state));
  const answer = state.outcome === 'loading' ? state.previous : state.value;
  if (answer === null) return { open: null, next: null, known: false };
  const todos = Array.isArray(answer.todos) ? answer.todos : [];
  return { open: todos.length, next: nextUp(todos), known: true };
}

/** Whether the session holds `billing:manage`: what the card shows, never an access check. */
export function useShowsBilling(client: OperationsClient, grantKey: string): boolean {
  const { state } = useRead<CapabilitiesResult>({
    grantKey,
    run: async () => await client.read<CapabilitiesResult>('session.capabilities', {}),
    deps: [client],
  });
  return (
    (state.outcome === 'ready' || state.outcome === 'empty') &&
    Array.isArray(state.value.grants) &&
    state.value.grants.some((grant) => grant.collection === 'billing' && grant.action === 'manage')
  );
}

/** The book's industries, A to Z; none while unread or refused. */
export function useIndustries(client: OperationsClient, grantKey: string): readonly string[] {
  const { state } = useRead<ClientListResult>({
    grantKey,
    run: async () => await client.read<ClientListResult>('client.list', {}),
    deps: [client],
  });
  if (state.outcome !== 'ready' || !Array.isArray(state.value.clients)) return [];
  return industriesOf(state.value.clients);
}

/** The team, for the owner field; a reader refused the list sees ids as "a former team member". */
export function useTeam(client: OperationsClient, grantKey: string): readonly TeamMemberView[] {
  const { state, refresh } = useRead<TeamListResult>({
    grantKey,
    run: async () => await client.read<TeamListResult>('team.list', {}),
    deps: [client],
  });
  useLiveRefresh(client, grantKey, 'people', refresh, !refusedReader(state));
  return state.outcome === 'ready' ? state.value.people : [];
}

/** The reads beside the record that the card's head draws from. */
export function useCardReads(
  client: OperationsClient,
  grantKey: string,
  recordId: string,
  changes: number,
) {
  return {
    team: useTeam(client, grantKey),
    work: useClientWork(client, grantKey, recordId, changes),
    industries: useIndustries(client, grantKey),
    showsBilling: useShowsBilling(client, grantKey),
  };
}
