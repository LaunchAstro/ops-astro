// SPDX-License-Identifier: AGPL-3.0-only
//
// The one "Delete this task?" step (50bf, Nathan's mockup): the task ⋯ menu's
// Delete task… and the board row's bin both ask it before `task.delete`.
// Cancel takes the focus when it opens, so Enter alone never deletes; Escape
// cancels. Drawn modal over the board and the dock, or in place inside the ⋯ menu.
// Modal is modal (S3282-1), as the search palette is: everything beside the
// scrim is inert while it is open, Tab and Shift+Tab stay on its buttons, and
// closing gives the focus back to what opened it (the row's bin).

import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactElement } from 'react';
import { Icon } from '@launchastro/ui';
import { createPortal } from 'react-dom';

interface DeleteConfirmProps {
  /** A delete is out: Delete task waits. */
  readonly busy: boolean;
  /** The server's refusal, in its words, once a delete was refused. */
  readonly refused?: string | null;
  readonly onCancel: () => void;
  readonly onDelete: () => void;
  /** Over the page with a scrim (the board), or in place (the ⋯ menu). */
  readonly modal?: boolean;
}

export function DeleteConfirm(props: DeleteConfirmProps): ReactElement {
  const title = useId();
  const body = useId();
  const scrim = useInertBehind(props.modal === true);
  const card = (
    <div
      className="delconfirm"
      role="alertdialog"
      aria-modal={props.modal === true || undefined}
      aria-labelledby={title}
      aria-describedby={body}
      data-confirm="delete-task"
      onKeyDown={(event) => {
        if (props.modal === true) keepTabInside(event);
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        props.onCancel();
      }}
    >
      <div className="delconfirm__head">
        <span className="delconfirm__mark" aria-hidden="true">
          <Icon name="trash" size="sm" />
        </span>
        <p className="delconfirm__title" id={title}>
          Delete this task?
        </p>
      </div>
      <p className="delconfirm__body" id={body}>
        It moves to the bin. An owner can restore it from there.
      </p>
      <ConfirmActions {...props} />
    </div>
  );
  // Over the page and the dock alike: the scrim sits on the body, above every layer.
  return props.modal === true
    ? createPortal(
        <div className="delconfirm__scrim" ref={scrim}>
          {card}
        </div>,
        document.body,
      )
    : card;
}

/**
 * While `on`, every other child of the body is inert, so no key or pointer
 * reaches the board or the dock; the focus goes back where it was on close.
 */
export function useInertBehind(on: boolean) {
  const scrim = useRef<HTMLDivElement>(null);
  // Read at the first render, before Cancel takes the focus in its own effect.
  const [opener] = useState(() =>
    document.activeElement instanceof HTMLElement ? document.activeElement : null,
  );
  useEffect(() => {
    if (!on) return;
    const behind = [...document.body.children].filter(
      (each) => each !== scrim.current && !each.hasAttribute('inert'),
    );
    for (const each of behind) each.setAttribute('inert', '');
    return () => {
      for (const each of behind) each.removeAttribute('inert');
      if (opener?.isConnected === true) opener.focus();
    };
  }, [on, opener]);
  return scrim;
}

/** Tab and Shift+Tab cycle the dialog's own enabled buttons and never leave it. */
export function keepTabInside(event: KeyboardEvent<HTMLElement>): void {
  if (event.key !== 'Tab') return;
  const stops = [...event.currentTarget.querySelectorAll<HTMLElement>('button:not([disabled])')];
  if (stops.length === 0) return;
  event.preventDefault();
  const at = stops.indexOf(document.activeElement as HTMLElement);
  const step = event.shiftKey ? -1 : 1;
  const next = at === -1 ? (event.shiftKey ? stops.length - 1 : 0) : at + step;
  stops[(next + stops.length) % stops.length]?.focus();
}

function ConfirmActions(props: DeleteConfirmProps): ReactElement {
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    cancel.current?.focus();
  }, []);
  return (
    <>
      {props.refused === null || props.refused === undefined ? null : (
        <p className="field__error" role="alert" data-task-delete-refused>
          {props.refused}
        </p>
      )}
      <div className="delconfirm__acts">
        <button
          ref={cancel}
          className="btn"
          type="button"
          data-confirm-keep
          onClick={props.onCancel}
        >
          Cancel
        </button>
        <button
          className="btn delconfirm__delete"
          type="button"
          data-confirm-delete
          disabled={props.busy}
          onClick={props.onDelete}
        >
          Delete task
        </button>
      </div>
    </>
  );
}
