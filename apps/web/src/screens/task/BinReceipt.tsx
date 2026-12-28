// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useState, type ReactElement } from 'react';
import type { OperationsClient } from '../../operations/client.ts';
import { useCommand } from '../../records/use-command.ts';
import { holding, useHeldOperations } from './held-operations.ts';

export interface DeletedTaskReceipt {
  readonly batchId: string;
  readonly count: number;
  readonly until: number;
}

/** The receipt a delete's answer carries, or null when it names no batch to restore. */
export function receiptOf(
  detail: Readonly<Record<string, unknown>> | null | undefined,
): DeletedTaskReceipt | null {
  if (typeof detail?.['batchId'] !== 'string') return null;
  return {
    batchId: detail['batchId'],
    count: typeof detail['deleted'] === 'number' ? detail['deleted'] : 1,
    until: Date.now() + 8000,
  };
}

function useUndo(until: number, absent: boolean): boolean {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setTimeout(() => setNow(Date.now()), Math.max(0, until - Date.now()));
    return () => window.clearTimeout(timer);
  }, [until]);
  return !absent && now < until;
}

/** The batch receipt survives a NOT_FOUND read, without retaining the deleted task. */
export function BinReceipt(props: {
  readonly client: OperationsClient;
  readonly bin: DeletedTaskReceipt;
  readonly absent?: boolean;
  readonly onRestored: () => void;
}): ReactElement {
  const command = useCommand();
  const held = useHeldOperations();
  const undo = useUndo(props.bin.until, props.absent === true);
  const restore = (): void => {
    if (command.locked) return;
    const body = { batchId: props.bin.batchId };
    const hold = holding(held, 'task.restore', body, () => props.client.newOperationId());
    command.run(
      () => props.client.mutate('task.restore', body, { operationId: hold.id }),
      (answer) => {
        hold.settle(answer.kind);
        if (answer.kind === 'ok') props.onRestored();
      },
    );
  };
  return (
    <>
      <p className="card__sub" role="status">
        {undo
          ? `${props.bin.count} task${props.bin.count === 1 ? '' : 's'} moved to the bin.`
          : 'In the bin. You can restore this task until the retention window ends.'}{' '}
        <button
          className="btn btn--ghost"
          type="button"
          disabled={command.locked}
          onClick={restore}
          data-task-undo={undo || undefined}
          data-task-restore
        >
          {undo ? 'Undo' : 'Restore'}
        </button>
      </p>
      {command.because === null ? null : (
        <p className="field__error" role="alert">
          {command.because}
        </p>
      )}
    </>
  );
}
