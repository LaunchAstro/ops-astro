// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { Button, Icon, Popover } from '@launchastro/ui';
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
  const command = useCommand();
  const elsewhere = usePageBusy();
  const busy = command.busy || elsewhere;
  const held = useHeldOperations();
  const owner = useRef(true);
  useEffect(() => {
    owner.current = true;
    return () => {
      owner.current = false;
    };
  }, []);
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
        setPanel(null);
        props.onBin({
          batchId: detail['batchId'],
          count: typeof detail['deleted'] === 'number' ? detail['deleted'] : 1,
          until: Date.now() + 8000,
        });
      },
    );
  };
  const copy = async (): Promise<void> => {
    setPanel(null);
    setCopyError(null);
    try {
      await navigator.clipboard.writeText(
        new URL(pathTo('agency:task-detail', { key: props.task.key }), window.location.href).href,
      );
      if (owner.current) setReceipt('Link copied.');
    } catch {
      if (owner.current) setCopyError('The link could not be copied. Try again.');
    }
  };
  const actions = (
    <TaskMenu
      panel={panel}
      onPanel={setPanel}
      busy={busy}
      binned={bin !== null}
      onCopy={() => {
        void copy();
      }}
      onDelete={remove}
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
    <>
      {bin !== null ? (
        <BinReceipt
          client={props.client}
          bin={bin}
          onRestored={() => {
            props.onBin(null);
            setReceipt('Task restored.');
            props.onChanged();
          }}
        />
      ) : receipt === null ? null : (
        <p className="card__sub" role="status">
          {receipt}
        </p>
      )}
      {command.because === null && copyError === null ? null : (
        <p className="field__error" role="alert">
          {command.because ?? copyError}
        </p>
      )}
    </>
  );
  return { actions, notices, binned: bin !== null };
}

function TaskMenu(props: {
  readonly panel: 'menu' | 'delete' | 'duplicate' | null;
  readonly onPanel: (next: 'menu' | 'delete' | 'duplicate' | null) => void;
  readonly busy: boolean;
  readonly binned: boolean;
  readonly task: Task;
  readonly onCopy: () => void;
  readonly onDelete: () => void;
  readonly duplicate: ReactElement;
}): ReactElement {
  const wrap = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = (): void => {
    props.onPanel(null);
    trigger.current?.focus();
  };
  useEffect(() => {
    if (props.panel === null) return;
    wrap.current
      ?.querySelector<HTMLElement>(
        props.panel === 'menu' ? '[role="menuitem"]' : '.popover button:not([disabled])',
      )
      ?.focus();
    const outside = (event: PointerEvent): void => {
      if (event.target instanceof Node && !wrap.current?.contains(event.target))
        props.onPanel(null);
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [props.panel]);
  return (
    <div
      ref={wrap}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          close();
        }
        if (props.panel !== 'menu' || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key))
          return;
        event.preventDefault();
        const items = [...(wrap.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
        const current = items.indexOf(document.activeElement as HTMLElement);
        const index =
          event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? items.length - 1
              : (current + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
        items[index]?.focus();
      }}
    >
      <button
        ref={trigger}
        className="dtp__action"
        type="button"
        aria-label="More actions"
        aria-haspopup="menu"
        aria-expanded={props.panel !== null}
        disabled={props.busy || props.binned}
        onClick={() => props.onPanel(props.panel === null ? 'menu' : null)}
      >
        <Icon name="more" size="sm" />
      </button>
      {props.panel === null ? null : (
        <Popover
          label={
            props.panel === 'menu'
              ? 'Task actions'
              : props.panel === 'delete'
                ? 'Delete this task'
                : 'Duplicate without contents'
          }
        >
          {props.panel === 'menu' ? (
            <div className="menu" role="menu">
              <button
                role="menuitem"
                tabIndex={-1}
                className="menu__opt"
                data-task-action="copy"
                onClick={props.onCopy}
              >
                Copy link
              </button>
              <button
                role="menuitem"
                tabIndex={-1}
                className="menu__opt"
                data-task-action="duplicate"
                onClick={() => props.onPanel('duplicate')}
              >
                Duplicate without contents
              </button>
              <button
                role="menuitem"
                tabIndex={-1}
                className="menu__opt"
                aria-disabled="true"
                title="Archive is not available yet"
              >
                Archive <span className="field__hint">Archive is not available yet</span>
              </button>
              <button
                role="menuitem"
                tabIndex={-1}
                className="menu__opt menu__opt--danger"
                data-task-action="delete"
                onClick={() => props.onPanel('delete')}
              >
                Delete…
              </button>
            </div>
          ) : props.panel === 'duplicate' ? (
            props.duplicate
          ) : (
            <>
              <p className="card__body">
                <b>Delete {props.task.key}?</b> It goes to the bin with its subtasks, time and chat.
                You can restore it until the retention window ends.
              </p>
              <div className="btnrow">
                <Button onClick={close}>Cancel</Button>
                <button
                  className="btn btn--primary"
                  type="button"
                  disabled={props.busy}
                  onClick={props.onDelete}
                  data-confirm-delete
                >
                  Delete
                </button>
              </div>
            </>
          )}
        </Popover>
      )}
    </div>
  );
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
