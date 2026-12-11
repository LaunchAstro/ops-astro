// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useId, useRef, type ReactElement, type ReactNode } from 'react';
import { Button } from '../kit/controls.tsx';
import { StartGroup } from './TeamGroupForms.tsx';
import { GroupMembers } from './TeamGroups.tsx';
import type { GroupAction, GroupThread, Teammate } from '../state/team.ts';

export function Dialog(props: {
  readonly title: string;
  readonly closeLabel?: string | null;
  readonly onClose: () => void;
  readonly children: ReactNode;
}): ReactElement {
  const box = useRef<HTMLDialogElement>(null);
  const title = useId();
  useEffect(() => {
    const dialog = box.current;
    const origin = document.activeElement;
    dialog?.showModal();
    return () => {
      dialog?.close();
      if (origin instanceof HTMLElement && origin.isConnected) origin.focus();
    };
  }, []);
  return (
    <dialog
      ref={box}
      className="card chat-dialog"
      aria-labelledby={title}
      onCancel={(event) => {
        event.preventDefault();
        props.onClose();
      }}
    >
      <h2 id={title}>{props.title}</h2>
      {props.children}
      {props.closeLabel === null ? null : (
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

export function ChatCreateDialog(props: {
  readonly people: readonly Teammate[];
  readonly onGroup: (action: GroupAction) => void;
  readonly onClose: () => void;
  readonly because: string | null;
  readonly pending?: boolean;
}): ReactElement {
  return (
    <Dialog title="Create a channel" onClose={props.onClose} closeLabel={null}>
      <StartGroup
        teammates={props.people}
        onGroup={props.onGroup}
        onClose={props.onClose}
        closeOnSubmit={false}
        submitLabel="Create"
        busy={props.pending}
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

export function ChatPeopleDialog(props: {
  readonly group: GroupThread;
  readonly me: string;
  readonly people: readonly Teammate[];
  readonly onGroup: (action: GroupAction) => void;
  readonly onClose: () => void;
}): ReactElement {
  const teammates = props.people.filter((person) => person.personId !== props.me);
  return (
    <Dialog title={`People in #${props.group.name}`} onClose={props.onClose}>
      <GroupMembers
        group={props.group}
        others={teammates.filter((person) => props.group.members.includes(person.personId))}
        teammates={teammates}
        onGroup={props.onGroup}
      />
    </Dialog>
  );
}
