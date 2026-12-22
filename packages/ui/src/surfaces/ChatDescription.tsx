// SPDX-License-Identifier: AGPL-3.0-only
import { useState, type ReactElement } from 'react';
import { Button } from '../kit/controls.tsx';
import { Dialog } from './ChatDialog.tsx';

export function ChatDescription(props: {
  readonly about: string;
  readonly onChange?: (about: string) => void;
  readonly pending: boolean;
  readonly because: string | null;
  readonly onSave: (about: string) => void;
  readonly onClose: () => void;
}): ReactElement {
  const [local, setLocal] = useState(props.about);
  const about = props.onChange ? props.about : local;
  return (
    <Dialog title="Edit description" onClose={props.onClose} closeLabel={null}>
      <form
        className="taskform"
        onSubmit={(event) => {
          event.preventDefault();
          if (!props.pending) props.onSave(about);
        }}
      >
        <label className="field">
          Description
          <textarea
            className="input"
            value={about}
            maxLength={2000}
            rows={4}
            disabled={props.pending}
            onChange={(event) => (props.onChange ?? setLocal)(event.target.value)}
          />
        </label>
        {props.because === null ? null : (
          <p className="field__error" role="alert">
            {props.because}
          </p>
        )}
        <Button type="submit" variant="primary" disabled={props.pending}>
          Save
        </Button>
        <Button onClick={props.onClose} variant="ghost">
          Cancel
        </Button>
      </form>
    </Dialog>
  );
}
