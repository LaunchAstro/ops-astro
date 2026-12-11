// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useRef, type KeyboardEvent, type ReactElement } from 'react';
import { Button, Icon, Popover } from '@launchastro/ui';
import type { InternalTaskDetail as Task } from '../../../../../packages/core-wire/src/index.ts';

type Panel = 'menu' | 'delete' | 'duplicate' | null;
interface Props {
  readonly panel: Panel;
  readonly onPanel: (next: Panel) => void;
  readonly busy: boolean;
  readonly binned: boolean;
  readonly task: Task;
  readonly onCopy: () => void;
  readonly onDelete: () => void;
  readonly duplicate: ReactElement;
}

function useMenu(props: Props) {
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
  const onKeyDown = menuKeys(props.panel, wrap, close);
  return { wrap, trigger, close, onKeyDown };
}
function menuKeys(
  panel: Panel,
  wrap: ReturnType<typeof useRef<HTMLDivElement | null>>,
  close: () => void,
) {
  return (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
    }
    if (panel !== 'menu' || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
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
  };
}

export function TaskMenu(props: Props): ReactElement {
  const { wrap, trigger, close, onKeyDown } = useMenu(props);
  return (
    <div ref={wrap} onKeyDown={onKeyDown}>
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
            <MenuOptions {...props} />
          ) : props.panel === 'duplicate' ? (
            props.duplicate
          ) : (
            <DeleteConfirmation {...props} close={close} />
          )}
        </Popover>
      )}
    </div>
  );
}

function MenuOptions(props: Props): ReactElement {
  const options = [
    { action: 'copy', label: 'Copy link', onClick: props.onCopy },
    {
      action: 'duplicate',
      label: 'Duplicate without contents',
      onClick: () => props.onPanel('duplicate'),
    },
    { action: 'archive', label: 'Archive', onClick: undefined },
    { action: 'delete', label: 'Delete…', onClick: () => props.onPanel('delete') },
  ];
  return (
    <div className="menu" role="menu">
      {options.map((option) => (
        <button
          key={option.action}
          role="menuitem"
          tabIndex={-1}
          className={`menu__opt${option.action === 'delete' ? ' menu__opt--danger' : ''}`}
          data-task-action={option.action}
          aria-disabled={option.action === 'archive' || undefined}
          title={option.action === 'archive' ? 'Archive is not available yet' : undefined}
          onClick={option.onClick}
        >
          {option.label}
          {option.action === 'archive' ? (
            <span className="field__hint"> Archive is not available yet</span>
          ) : null}
        </button>
      ))}
    </div>
  );
}
function DeleteConfirmation(props: Props & { readonly close: () => void }): ReactElement {
  return (
    <>
      <p className="card__body">
        <b>Delete {props.task.key}?</b> It goes to the bin with its subtasks, time and chat. You can
        restore it until the retention window ends.
      </p>
      <div className="btnrow">
        <Button onClick={props.close}>Cancel</Button>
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
  );
}
