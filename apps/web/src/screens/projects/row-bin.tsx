// SPDX-License-Identifier: AGPL-3.0-only
//
// The board row's bin (50bf). It replaces the hover box's "go to the work"
// door: the bin asks "Delete this task?" first, then sends the same
// `task.delete` the task page's ⋯ menu sends, at the revision the row was read
// at. No new server path: a refusal (money, a run or a client's history, no
// `task:decide`, or a stale row) is quoted in the server's words in the
// dialog, which stays open on it. A delete that lands closes the dialog,
// rereads the board and says it moved to the bin, with Undo for a few seconds
// (`task.restore`, the task page's receipt). The bin is offered only while
// the reader may hold `task:decide`.

import { useState, type ReactElement } from 'react';
import type { ProjectRow, RowActions } from '@launchastro/ui';
import type { OperationsClient } from '../../operations/client.ts';
import { useCommand } from '../../records/use-command.ts';
import { mayOffer, useAnsweredKeys } from '../../data/held-keys.ts';
import { holding, useHeldOperations } from '../task/held-operations.ts';
import { DeleteConfirm } from '../task/DeleteConfirm.tsx';
import { BinReceipt, type DeletedTaskReceipt } from '../task/BinReceipt.tsx';

/** How long Undo is offered after a row's delete lands. */
const UNDO_MS = 8000;

/** `task.delete` on one row, at its revision; a landed delete hands back its bin receipt. */
function useBinDelete(
  client: OperationsClient,
  onDeleted: (bin: DeletedTaskReceipt | null) => void,
) {
  const command = useCommand();
  const held = useHeldOperations();
  const remove = (row: ProjectRow): void => {
    if (command.busy) return;
    const body = { recordId: row.id };
    const hold = holding(held, 'task.delete', { ...body, revision: row.revision }, () =>
      client.newOperationId(),
    );
    command.run(
      () =>
        client.mutate('task.delete', body, {
          ...(row.revision === undefined ? {} : { expectedRevision: row.revision }),
          operationId: hold.id,
        }),
      (answer) => {
        hold.settle(answer.kind);
        if (answer.kind !== 'ok') return;
        const detail = answer.value.detail;
        const batchId = detail?.['batchId'];
        const deleted = detail?.['deleted'];
        onDeleted(
          typeof batchId === 'string'
            ? {
                batchId,
                count: typeof deleted === 'number' ? deleted : 1,
                until: Date.now() + UNDO_MS,
              }
            : null,
        );
      },
    );
  };
  return { command, remove };
}

export function useRowBin(
  client: OperationsClient,
  reload: () => void,
  /** The batches restored elsewhere on the page: their receipt here is spent (#3798). */
  restored?: ReadonlySet<string>,
): {
  readonly actions: Pick<RowActions, 'onDelete'>;
  readonly drawn: ReactElement | null;
} {
  const [asking, setAsking] = useState<ProjectRow | null>(null);
  const [receipt, setBin] = useState<DeletedTaskReceipt | null>(null);
  const bin = receipt !== null && restored?.has(receipt.batchId) === true ? null : receipt;
  const keys = useAnsweredKeys(client);
  const { command, remove } = useBinDelete(client, (landed) => {
    setAsking(null);
    setBin(landed);
    reload();
  });
  const undone = (): void => {
    setBin(null);
    reload();
  };
  const onDelete = (row: ProjectRow): void => {
    command.reset();
    setAsking(row);
  };
  return {
    actions: mayOffer(keys, 'task:decide') ? { onDelete } : {},
    drawn:
      asking === null && bin === null ? null : (
        <>
          {bin === null ? null : (
            <div data-row-bin-receipt>
              <BinReceipt client={client} bin={bin} onRestored={undone} />
            </div>
          )}
          {asking === null ? null : (
            <DeleteConfirm
              modal
              busy={command.busy}
              refused={command.because}
              onCancel={() => setAsking(null)}
              onDelete={() => remove(asking)}
            />
          )}
        </>
      ),
  };
}
