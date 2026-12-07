// SPDX-License-Identifier: AGPL-3.0-only
//
// The draft's client, stage, priority, description and agent brief (U112).
// Each change goes to `put` like every other draft field; Create writes the
// client first, through `task.set_party`, then the rest through
// `task.set_stage` and `task.update`. There is no project (#2585).
//
// **The client is chosen here, not on the task.** The draft's own defaults
// (its category) are content once written, which locks the task's client
// (S0-5), so a task from a page with no client gets one only on its draft.
//
// **The client list is read only when wanted**: when the Client select is
// first focused; until then a page's client is named as the one the draft was
// filed from. Create never waits on it.

import { useEffect, useState, type ReactElement } from 'react';
import { TASK_STAGES, type ClientListResult } from '../../../../../packages/core-wire/src/index.ts';
import { isRefusal, isUnavailable, type OperationsClient } from '../../operations/client.ts';
import { DraftField } from './DraftField.tsx';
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
const PRIORITIES: readonly Choice[] = [1, 2, 3, 4].map((value) => ({
  id: String(value),
  title: `P${String(value)}`,
}));

export function DraftDetails(props: Props): ReactElement {
  const { draft, put } = props;
  return (
    <>
      <DraftClient {...props} />
      <Select
        id="panel-draft-stage"
        label="Stage"
        locked={props.locked}
        value={draft.stage}
        choices={STAGES}
        onChoose={(stage) => {
          put({ stage });
        }}
      />
      <Select
        id="panel-draft-priority"
        label="Priority"
        locked={props.locked}
        value={draft.priority === null ? null : String(draft.priority)}
        choices={PRIORITIES}
        onChoose={(value) => {
          put({ priority: value === null ? null : Number(value) });
        }}
      />
      <Words id="panel-draft-description" label="Description" {...props} field="description" />
      <Words id="panel-draft-brief" label="Agent brief" {...props} field="agentBrief" />
    </>
  );
}

function Words(
  props: Props & {
    readonly id: string;
    readonly label: string;
    readonly field: 'description' | 'agentBrief';
  },
): ReactElement {
  return (
    <DraftField id={props.id} label={props.label}>
      <textarea
        id={props.id}
        className="input"
        readOnly={props.locked}
        value={props.draft[props.field]}
        onChange={(event) => {
          props.put({ [props.field]: event.target.value });
        }}
      />
    </DraftField>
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

function DraftClient(props: Props): ReactElement {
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
