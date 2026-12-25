// SPDX-License-Identifier: AGPL-3.0-only
//
// The controls the split page takes from the old task page (#3781), each the
// old page's own piece: the request to delete the task and Restart under its
// name, the top-up and the proposal on the Agent side. A person is drawn only
// the ones they may use (`may.ts`).

import type { ReactElement } from 'react';
import { ProposalForms } from '../../views/proposal-forms.tsx';
import { useTaskExecution, type TaskExecutionRead } from '../../views/task-execution.ts';
import type { DeletedTaskReceipt } from './BinReceipt.tsx';
import { DeleteRequest } from './DeleteRequest.tsx';
import type { LoadedProps } from './loaded-props.ts';
import { useTaskMay, type TaskMay } from './may.ts';
import { runLineOf } from './run-line.ts';
import { RunStatus } from './RunStatus.tsx';

interface SplitReads {
  readonly may: TaskMay;
  /** One admitted execution answer for the run line and the Agent side. */
  readonly execution: TaskExecutionRead;
}

/** What these controls are drawn from, read once for the page. */
export function useSplitReads(
  props: Pick<LoadedProps, 'client' | 'grantKey' | 'task' | 'taskRead'>,
): SplitReads {
  const { client, grantKey, task } = props;
  const may = useTaskMay(client, grantKey);
  const execution = useTaskExecution({
    client,
    grantKey,
    taskKey: task.key,
    taskId: task.id,
    readOf: props.taskRead,
  });
  return { may, execution };
}

type WaitingProps = Pick<LoadedProps, 'client' | 'task' | 'onChanged'> &
  SplitReads & {
    readonly onBin: (bin: DeletedTaskReceipt) => void;
  };

/** Under the name, on either side of the page: what waits on a person. */
export function SplitWaiting(props: WaitingProps): ReactElement {
  const { client, task, may } = props;
  const run = runLineOf(task.proposals, props.execution, task.id);
  const restart = may.restart ? { client, onRestarted: props.onChanged } : undefined;
  return (
    <>
      {may.unread ? <MayUnread onRetry={may.reload} /> : null}
      {/* Only a stop short of a finish is told here: the Agent side has the runs. */}
      {run.restart === undefined ? null : <RunStatus task={task} run={run} restart={restart} />}
      <DeleteRequest
        client={client}
        task={task}
        disabled={false}
        mayAnswer={may.answerDelete}
        onAnswered={props.onChanged}
        onBinned={props.onBin}
      />
    </>
  );
}

function MayUnread(props: { readonly onRetry: () => void }): ReactElement {
  return (
    <p className="card__sub" role="status" data-may="unread">
      What you may do on this task could not be read, so some buttons are not shown.{' '}
      <button className="btn btn--sm btn--secondary" type="button" onClick={props.onRetry}>
        Try again
      </button>
    </p>
  );
}

/** The Agent side's money forms, under the pane that shows the runs and their gates. */
export function SplitForms(props: LoadedProps & { readonly may: TaskMay }): ReactElement | null {
  const { task, may } = props;
  const envelope = task.envelope ?? null;
  if (!may.propose && (!may.topUp || envelope === null)) return null;
  return (
    <section className="sb__sect" data-split-forms>
      <ProposalForms
        may={may}
        client={props.client}
        recordId={task.id}
        revision={task.revision}
        envelope={envelope}
        capCurrency={task.capCurrency}
        topUpNote={props.topUpNote}
        onTopUpNote={props.onTopUpNote}
        onTopUpStepUp={props.onTopUpStepUp}
        proposeRefusal={props.proposeRefusal}
        onProposeRefused={props.onProposeRefused}
        proposeDraft={props.proposeDraft}
        onProposeDraft={props.onProposeDraft}
        onChanged={props.onChanged}
      />
    </section>
  );
}
