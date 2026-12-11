// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { TaskMenu } from './TaskMenu.tsx';
import type { InternalTaskDetail as Task } from '../../../../../packages/core-wire/src/index.ts';
import type { OperationsClient } from '../../operations/client.ts';
import { useCommand } from '../../records/use-command.ts';
import { usePageBusy } from '../../records/page-writes.ts';
import { holding, useHeldOperations } from './held-operations.ts';
import { DuplicateForm } from './DuplicateForm.tsx';
import { realClientFacts, realDuplicate, type ClientSeams } from './client-seam.ts';
import { RecordState } from '../../views/record-state.tsx';
import { pathTo } from '../../routes.ts';
import { BinReceipt, type DeletedTaskReceipt } from './BinReceipt.tsx';

type Props = ClientSeams & {
  readonly client: OperationsClient;
  readonly grantKey: string;
  readonly task: Task;
  readonly onChanged: () => void;
  readonly onDuplicated?: ((key: string) => void) | undefined;
  readonly bin: DeletedTaskReceipt | null;
  readonly onBin: (next: DeletedTaskReceipt | null) => void;
};

export function useTaskActions(props: Props) {
  const [panel, setPanel] = useState<'menu' | 'delete' | 'duplicate' | null>(null);
  const [receipt, setReceipt] = useState<string | null>(null);
  const { bin } = props;
  const [copyError, setCopyError] = useState<string | null>(null);
  const command = useDeleteTask(props, () => setPanel(null));
  const busy = command.busy || usePageBusy();
  const copy = useCopyTask(props.task, () => setPanel(null), setReceipt, setCopyError);
  const actions = (
    <TaskMenu
      panel={panel}
      onPanel={setPanel}
      busy={busy}
      binned={bin !== null}
      onCopy={() => {
        void copy();
      }}
      onDelete={command.remove}
      task={props.task}
      duplicate={
        <DuplicateTask
          {...props}
          onDone={(key) => {
            setPanel(null);
            if (key !== null) {
              setReceipt(`Duplicated as ${key}.`);
              props.onDuplicated?.(key);
            }
          }}
        />
      }
    />
  );
  const notices = (
    <ActionNotices
      {...props}
      receipt={receipt}
      because={command.because}
      copyError={copyError}
      onReceipt={setReceipt}
    />
  );

  return { actions, notices, binned: bin !== null };
}

function DuplicateTask(
  props: Props & { readonly onDone: (key: string | null) => void },
): ReactElement {
  const source = useMemo(() => realClientFacts(props.client), [props.client]);
  const duplicate = useMemo(() => realDuplicate(props.client), [props.client]);
  const facts = (props.clientFacts ?? source).useFacts(props.task, props.grantKey);
  return (
    <RecordState state={facts.state} subject="clients" onRetry={facts.reload}>
      {(value) => (
        <DuplicateForm
          task={props.task}
          choices={value.choices.filter((choice) => choice.id !== value.current)}
          send={duplicate.send}
          onCancel={() => props.onDone(null)}
          onDuplicated={props.onDone}
        />
      )}
    </RecordState>
  );
}

function useDeleteTask(props: Props, onRemoved: () => void) {
  const command = useCommand();
  const busy = command.busy || usePageBusy();
  const held = useHeldOperations();
  const remove = (): void => {
    if (busy) return;
    const body = { recordId: props.task.id };
    const hold = holding(held, 'task.delete', { ...body, revision: props.task.revision }, () =>
      props.client.newOperationId(),
    );
    command.run(
      () =>
        props.client.mutate('task.delete', body, {
          expectedRevision: props.task.revision,
          operationId: hold.id,
        }),
      (answer) => {
        hold.settle(answer.kind);
        if (answer.kind !== 'ok') return;
        const detail = answer.value.detail;
        if (typeof detail?.['batchId'] !== 'string') return;
        onRemoved();
        props.onBin({
          batchId: detail['batchId'],
          count: typeof detail['deleted'] === 'number' ? detail['deleted'] : 1,
          until: Date.now() + 8000,
        });
      },
    );
  };
  return { ...command, remove };
}
function useCopyTask(
  task: Task,
  close: () => void,
  setReceipt: (receipt: string) => void,
  setCopyError: (error: string | null) => void,
) {
  const owner = useRef(true);
  useEffect(() => {
    owner.current = true;
    return () => {
      owner.current = false;
    };
  }, []);
  const copy = async (): Promise<void> => {
    close();
    setCopyError(null);
    try {
      await navigator.clipboard.writeText(
        new URL(pathTo('agency:task-detail', { key: task.key }), window.location.href).href,
      );
      if (owner.current) setReceipt('Link copied.');
    } catch {
      if (owner.current) setCopyError('The link could not be copied. Try again.');
    }
  };
  return copy;
}
function ActionNotices(
  props: Props & {
    readonly receipt: string | null;
    readonly because: string | null;
    readonly copyError: string | null;
    readonly onReceipt: (receipt: string) => void;
  },
): ReactElement {
  const { bin, receipt } = props;
  return (
    <>
      {bin === null ? (
        receipt === null ? null : (
          <p className="card__sub" role="status">
            {receipt}
          </p>
        )
      ) : (
        <BinReceipt
          client={props.client}
          bin={bin}
          onRestored={() => {
            props.onBin(null);
            props.onReceipt('Task restored.');
            props.onChanged();
          }}
        />
      )}
      {props.because === null && props.copyError === null ? null : (
        <p className="field__error" role="alert">
          {props.because ?? props.copyError}
        </p>
      )}
    </>
  );
}
