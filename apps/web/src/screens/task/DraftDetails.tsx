// SPDX-License-Identifier: AGPL-3.0-only
//
// The draft's client and stage (U112). Each change goes to `put` like every
// other draft field; Create writes the client first, through
// `task.set_party`, then the stage through `task.set_stage`. There is no
// project (#2585).
//
// **The client is chosen here, not on the task.** A task's category is
// content once written, which locks its client (S0-5), so a task gets its
// client on its draft.
//
// **The client list is read only when wanted**: when the Client select is
// first focused. A new draft has no client (#2586): it is picked by hand.
// Create never waits on the list.

import { useEffect, useState, type ReactElement } from 'react';
import { TASK_STAGES, type ClientListResult } from '../../../../../packages/core-wire/src/index.ts';
import { isRefusal, isUnavailable, type OperationsClient } from '../../operations/client.ts';
import type { TaskDraft } from './task-draft.ts';
import { Select, type Choice } from './DraftSelect.tsx';

interface Props {
  readonly client: OperationsClient;
  readonly draft: TaskDraft;
  readonly put: (next: Partial<TaskDraft>) => void;
  readonly locked: boolean;
}

const STAGES: readonly Choice[] = TASK_STAGES.list().map((stage) => ({
  id: stage.id,
  title: stage.label,
}));

export function DraftStage(props: Props): ReactElement {
  return (
    <Select
      id="panel-draft-stage"
      label="Stage"
      locked={props.locked}
      value={props.draft.stage}
      choices={STAGES}
      onChoose={(stage) => {
        props.put({ stage });
      }}
    />
  );
}

/** The business's clients, read once `asked`; null until they answer. */
function useClients(client: OperationsClient, asked: boolean) {
  const [answer, setAnswer] = useState<readonly Choice[] | 'failed' | null>(null);
  useEffect(() => {
    if (!asked) return;
    let live = true;
    void client.read<ClientListResult>('client.list', {}).then((read) => {
      if (!live) return null;
      setAnswer(
        isRefusal(read) || isUnavailable(read) || !Array.isArray(read.value.clients)
          ? 'failed'
          : read.value.clients.map((each) => ({ id: each.clientId, title: each.name })),
      );
      return null;
    });
    return () => {
      live = false;
    };
  }, [asked, client]);
  return answer;
}

export function DraftClient(props: Props): ReactElement {
  const chosen = props.draft.clientId;
  const [asked, setAsked] = useState(false);
  const answer = useClients(props.client, asked);
  const listed = Array.isArray(answer) ? answer : [];
  const shown =
    chosen === null || listed.some((choice) => choice.id === chosen)
      ? listed
      : [...listed, { id: chosen, title: 'The client it was filed from' }];
  return (
    <>
      <Select
        id="panel-draft-client"
        label="Client"
        none="No client"
        locked={props.locked}
        value={chosen}
        choices={shown}
        onFocus={() => {
          setAsked(true);
        }}
        onChoose={(clientId) => {
          props.put({ clientId });
        }}
      />
      {answer === 'failed' ? (
        <p className="card__sub">The client list could not be loaded.</p>
      ) : null}
    </>
  );
}
