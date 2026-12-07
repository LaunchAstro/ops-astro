// SPDX-License-Identifier: AGPL-3.0-only
//
// The draft's assignee (U112): a person, an AI agent by name, or nobody. A
// fresh draft names the person creating it (#2586), read from `team.list`'s
// `you`, unless they choose first; a reader that list refuses gets nobody. The
// people and the agents the reader may direct are read when the select is
// first focused, so Create never waits on them; a draft that already names an
// owner shows that name until they answer. Create writes the choice by
// `task.assign`, a person as `assignee` and an agent as `agent`. Choosing an
// agent records the assignment and starts no run: a person launches one.

import { useEffect, useRef, useState, type ReactElement, type RefObject } from 'react';
import type {
  PersonListResult,
  TaskBoardResult,
  TeamListResult,
} from '../../../../../packages/core-wire/src/index.ts';
import { isRefusal, isUnavailable, type OperationsClient } from '../../operations/client.ts';
import type { TaskDraft } from './task-draft.ts';
import { Select, type Choice } from './DraftSelect.tsx';

type Owner = NonNullable<TaskDraft['owner']>;

const valueOf = (owner: Owner): string =>
  `${owner.agent === true ? 'agent' : 'person'}:${owner.id}`;
const labelOf = (owner: Owner): string => (owner.agent === true ? `AI: ${owner.name}` : owner.name);

/** The people, then the agents the reader may direct, read once `asked`; empty until they answer. */
function useOwners(client: OperationsClient, asked: boolean): readonly Owner[] {
  const [owners, setOwners] = useState<readonly Owner[]>([]);
  useEffect(() => {
    if (!asked) return;
    let live = true;
    void Promise.all([
      client.read<PersonListResult>('person.list', {}),
      client.read<TaskBoardResult>('task.board', { board: null }),
    ]).then(([people, board]) => {
      if (!live) return null;
      const persons = isRefusal(people) || isUnavailable(people) ? [] : people.value.persons;
      const agents = isRefusal(board) || isUnavailable(board) ? [] : (board.value.myAgents ?? []);
      setOwners([
        ...persons.map((person) => ({ id: person.personId, name: person.name })),
        ...agents.map((agent) => ({ id: agent.agentId, name: agent.name, agent: true as const })),
      ]);
      return null;
    });
    return () => {
      live = false;
    };
  }, [asked, client]);
  return owners;
}

/** The reader's own person in a `team.list` answer, or null for anything else. */
function creatorIn(value: unknown): Owner | null {
  // Read as the server's answer, not as the type it should have: anything else names nobody.
  if (typeof value !== 'object' || value === null) return null;
  const { you, people } = value as Partial<TeamListResult>;
  if (typeof you !== 'string' || !Array.isArray(people)) return null;
  const name: unknown = people.find((person) => person?.personId === you)?.name;
  return typeof name === 'string' && name.trim() !== '' ? { id: you, name } : null;
}

/** On a fresh draft with no assignee, the person creating it, unless they choose first. */
function useCreator(props: DraftOwnerProps): RefObject<boolean> {
  const chose = useRef(false);
  useEffect(() => {
    if (props.fresh !== true || props.draft.owner !== null) return;
    let live = true;
    void props.client.read<TeamListResult>('team.list', {}).then((read) => {
      const me = isRefusal(read) || isUnavailable(read) ? null : creatorIn(read.value);
      if (live && !chose.current && me !== null) props.prefill?.({ owner: me });
      return null;
    });
    return () => {
      live = false;
    };
  }, []);
  return chose;
}

interface DraftOwnerProps {
  readonly client: OperationsClient;
  readonly draft: TaskDraft;
  readonly put: (next: Partial<TaskDraft>) => void;
  readonly locked: boolean;
  /** A fresh draft, not one kept from before: only it is given the creator. */
  readonly fresh?: boolean;
  /** Shows the creator on the fresh draft without keeping it. */
  readonly prefill?: (next: Partial<TaskDraft>) => void;
}

export function DraftOwner(props: DraftOwnerProps): ReactElement {
  const chosen = props.draft.owner;
  const chose = useCreator(props);
  const [asked, setAsked] = useState(false);
  const owners = useOwners(props.client, asked);
  const offered =
    chosen === null || owners.some((owner) => valueOf(owner) === valueOf(chosen))
      ? owners
      : [chosen, ...owners];
  const choices: readonly Choice[] = offered.map((owner) => ({
    id: valueOf(owner),
    title: labelOf(owner),
  }));
  return (
    <Select
      id="panel-draft-owner"
      label="Assignee"
      none="Unassigned"
      locked={props.locked}
      value={chosen === null ? null : valueOf(chosen)}
      choices={choices}
      onFocus={() => {
        setAsked(true);
      }}
      onChoose={(value) => {
        chose.current = true;
        props.put({ owner: offered.find((owner) => valueOf(owner) === value) ?? null });
      }}
    />
  );
}
