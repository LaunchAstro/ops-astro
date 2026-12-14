// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useRef, type KeyboardEvent, type ReactElement } from 'react';
import { Icon, Popover, type GlyphName } from '@launchastro/ui';
import type { InternalTaskDetail as Task } from '../../../../../packages/core-wire/src/index.ts';
import { DeleteConfirm } from './DeleteConfirm.tsx';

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
        props.panel === 'menu'
          ? '[role="menuitem"]'
          : '.popover [data-confirm-keep], .popover button:not([disabled])',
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
                : 'Duplicate task'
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

// The menu as Nathan's mockup draws it (50bf): full-width rows with a glyph,
// Archive held with a Soon tag, and Delete task… apart under a rule, in red.
interface Option {
  readonly action: 'copy' | 'duplicate' | 'archive' | 'delete';
  readonly label: string;
  readonly icon: GlyphName;
  readonly onClick: (() => void) | undefined;
}
function MenuOptions(props: Props): ReactElement {
  const options: readonly Option[] = [
    { action: 'copy', label: 'Copy link', icon: 'link', onClick: props.onCopy },
    {
      action: 'duplicate',
      label: 'Duplicate task',
      icon: 'copy',
      onClick: () => props.onPanel('duplicate'),
    },
    { action: 'archive', label: 'Archive', icon: 'archive', onClick: undefined },
  ];
  return (
    <div className="menu taskmenu" role="menu" aria-label="Task actions">
      {options.map((option) => (
        <MenuOption key={option.action} option={option} />
      ))}
      <hr className="taskmenu__rule" />
      <MenuOption
        option={{
          action: 'delete',
          label: 'Delete task…',
          icon: 'trash',
          onClick: () => props.onPanel('delete'),
        }}
      />
    </div>
  );
}
function MenuOption({ option }: { readonly option: Option }): ReactElement {
  const held = option.action === 'archive';
  return (
    <button
      role="menuitem"
      type="button"
      tabIndex={-1}
      className={`menu__opt${option.action === 'delete' ? ' menu__opt--danger' : ''}`}
      data-task-action={option.action}
      aria-disabled={held || undefined}
      title={held ? 'Archive is not available yet' : undefined}
      onClick={option.onClick}
    >
      <Icon name={option.icon} size="sm" />
      <span className="menu__label">{option.label}</span>
      {held ? <span className="menu__soon">Soon</span> : null}
    </button>
  );
}
function DeleteConfirmation(props: Props & { readonly close: () => void }): ReactElement {
  return <DeleteConfirm busy={props.busy} onCancel={props.close} onDelete={props.onDelete} />;
}
