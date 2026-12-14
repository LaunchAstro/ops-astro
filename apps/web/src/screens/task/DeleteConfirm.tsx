// SPDX-License-Identifier: AGPL-3.0-only
//
// The one "Delete this task?" step (50bf, Nathan's mockup): the task ⋯ menu's
// Delete task… and the board row's bin both ask it before `task.delete`.
// Cancel takes the focus when it opens, so Enter alone never deletes; Escape
// cancels. Drawn modal over the board and the dock, or in place inside the ⋯ menu.

import { useEffect, useId, useRef, type ReactElement } from 'react';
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
  const card = (
    <div
      className="delconfirm"
      role="alertdialog"
      aria-modal={props.modal === true || undefined}
      aria-labelledby={title}
      aria-describedby={body}
      data-confirm="delete-task"
      onKeyDown={(event) => {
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
    ? createPortal(<div className="delconfirm__scrim">{card}</div>, document.body)
    : card;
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
