// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useId, useRef, type ReactElement, type ReactNode } from 'react';
import { Button, IconButton } from '../kit/controls.tsx';
import { StartGroup } from './TeamGroupForms.tsx';
import { GroupMembers } from './TeamGroups.tsx';
import type { GroupAction, GroupThread, Teammate } from '../state/team.ts';

interface DialogProps {
  readonly title: string;
  readonly closeLabel?: string | null;
  readonly closeIconLabel?: string;
  readonly focusFirstField?: boolean;
  readonly onClose: () => void;
  readonly children: ReactNode;
}

export function Dialog(props: DialogProps): ReactElement {
  const box = useRef<HTMLDialogElement>(null);
  const title = useId();
  useEffect(() => {
    const dialog = box.current;
    const origin = document.activeElement;
    dialog?.showModal();
    if (props.focusFirstField)
      dialog?.querySelector<HTMLInputElement>('input[type="text"]')?.focus();
    return () => {
      dialog?.close();
      if (origin instanceof HTMLElement && origin.isConnected) origin.focus();
    };
  }, [props.focusFirstField]);
  return (
    <dialog
      ref={box}
      className="card chat-dialog"
      aria-labelledby={title}
      onKeyDown={(event) => {
        if (event.key === 'Escape') event.stopPropagation();
      }}
      onCancel={(event) => {
        event.preventDefault();
        props.onClose();
      }}
    >
      {props.closeIconLabel ? (
        <header className="card__head">
          <h2 className="card__title" id={title}>
            {props.title}
          </h2>
          <IconButton icon="cross-small" label={props.closeIconLabel} onClick={props.onClose} />
        </header>
      ) : (
        <h2 id={title}>{props.title}</h2>
      )}
      {props.children}
      {props.closeIconLabel || props.closeLabel === null ? null : (
        <Button variant="ghost" onClick={props.onClose}>
          {props.closeLabel ?? 'Close'}
        </Button>
      )}
    </dialog>
  );
}

export function Toast(props: { readonly children: string }): ReactElement {
  return (
    <div className="card chat-toast" role="status">
      {props.children}
    </div>
  );
}

interface DirectoryProps {
  readonly people: readonly Teammate[] | null;
  readonly retry?: (() => void) | undefined;
}

// The page retry is outside the modal and cannot receive focus.
function DirectoryNotice({ people, retry }: DirectoryProps) {
  if (people !== null) return null;
  return (
    <p role="status">
      {retry ? 'Teammate names are unavailable. ' : 'Loading teammate names…'}
      {retry ? (
        <button
          type="button"
          className="btn btn--sm"
          aria-label="Retry teammate names"
          onClick={retry}
        >
          Try again
        </button>
      ) : null}
    </p>
  );
}

export function ChatCreateDialog(
  props: DirectoryProps & {
    readonly onGroup: (action: GroupAction) => void;
    readonly onClose: () => void;
    readonly because: string | null;
    readonly pending?: boolean;
  },
): ReactElement {
  return (
    <Dialog title="Create a channel" onClose={props.onClose} closeLabel={null}>
      <DirectoryNotice {...props} />
      <StartGroup
        teammates={props.people}
        onGroup={props.onGroup}
        onClose={props.onClose}
        closeOnSubmit={false}
        submitLabel="Create"
        busy={props.pending || props.people === null}
        allowOpen
      />
      {props.because === null ? null : (
        <p className="field__error" role="alert">
          {props.because}
        </p>
      )}
    </Dialog>
  );
}

export function ChatPeopleDialog(
  props: DirectoryProps & {
    readonly group: GroupThread;
    readonly me: string;
    readonly onGroup: (action: GroupAction) => void;
    readonly onClose: () => void;
  },
): ReactElement {
  const teammates = props.people?.filter((person) => person.personId !== props.me) ?? null;
  return (
    <Dialog title={`People in #${props.group.name}`} onClose={props.onClose}>
      <DirectoryNotice {...props} />
      <div hidden={teammates === null}>
        <GroupMembers
          group={props.group}
          others={
            teammates?.filter((person) => props.group.members.includes(person.personId)) ?? []
          }
          teammates={teammates}
          onGroup={props.onGroup}
        />
      </div>
    </Dialog>
  );
}
