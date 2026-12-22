// SPDX-License-Identifier: AGPL-3.0-only
//
// The Team panel's group forms (C71-G): starting a group with a name and two
// or more of the strip's teammates, and renaming one. Both send trimmed words
// and nothing when the words are empty. Each teammate is picked with the kit's
// checkbox, its label the teammate's name.

import { useState, type ReactElement } from 'react';
import { Checkbox, Segmented } from '../kit/controls-toggles.tsx';
import type { GroupAction, GroupThread, Teammate } from '../state/team.ts';

type Act = (action: GroupAction) => void;

function useInvitees(teammates: readonly Teammate[] | null) {
  const [chosen, setChosen] = useState<readonly string[]>([]);
  if (teammates !== null) {
    const eligible = chosen.filter((id) => teammates.some((person) => person.personId === id));
    if (eligible.length !== chosen.length) setChosen(eligible);
  }
  const toggle = (id: string): void => {
    if (teammates !== null)
      setChosen((was) => (was.includes(id) ? was.filter((c) => c !== id) : [...was, id]));
  };
  return { chosen, toggle };
}

/** A name and two or more teammates. */
export function StartGroup(props: {
  readonly teammates: readonly Teammate[] | null;
  readonly onGroup: Act;
  readonly onClose: () => void;
  readonly closeOnSubmit?: boolean;
  readonly submitLabel?: string;
  readonly busy?: boolean | undefined;
  readonly allowOpen?: boolean;
}): ReactElement {
  const [name, setName] = useState('');
  const { chosen, toggle } = useInvitees(props.teammates);
  const [open, setOpen] = useState(false);
  const said = name.trim();
  const ready =
    said !== '' && (open || chosen.length >= 2) && props.busy !== true && props.teammates !== null;
  return (
    <form
      className="tmc__new"
      onSubmit={(event) => {
        event.preventDefault();
        if (!ready) return;
        props.onGroup({
          do: 'start',
          name: said,
          members: chosen,
          ...(open ? { open: true } : {}),
        });
        if (props.closeOnSubmit !== false) props.onClose();
      }}
    >
      <NameField value={name} onChange={setName} channel={open} />
      {props.allowOpen === true ? (
        <Visibility open={open} onChange={setOpen} busy={props.busy} />
      ) : null}
      <PeoplePicker teammates={props.teammates} chosen={chosen} toggle={toggle} open={open} />
      <FormButtons
        label={props.submitLabel ?? 'Start'}
        disabled={!ready}
        onCancel={props.onClose}
      />
    </form>
  );
}

function PeoplePicker({
  teammates,
  chosen,
  toggle,
  open,
}: {
  readonly teammates: readonly Teammate[] | null;
  readonly chosen: readonly string[];
  readonly toggle: (id: string) => void;
  readonly open: boolean;
}): ReactElement {
  const options = teammates ?? chosen.map((personId) => ({ personId, name: 'Teammate' }));
  return (
    <fieldset className="tmc__pick">
      <legend>{open ? 'Invite people (optional)' : 'With'}</legend>
      {options.map((person) => (
        <label key={person.personId} data-pick={person.personId}>
          <Checkbox
            label={person.name}
            disabled={teammates === null}
            checked={chosen.includes(person.personId)}
            onChange={() => {
              toggle(person.personId);
            }}
          />
          {person.name}
        </label>
      ))}
    </fieldset>
  );
}

function Visibility(props: {
  readonly open: boolean;
  readonly onChange: (value: boolean) => void;
  readonly busy: boolean | undefined;
}): ReactElement {
  return (
    <>
      <Segmented
        label="Visibility"
        value={props.open ? 'open' : 'invited'}
        options={[
          { value: 'open', label: 'Everyone on the team' },
          { value: 'invited', label: 'Invited people only' },
        ]}
        onChange={(value) => props.onChange(value === 'open')}
        disabled={props.busy}
      />
      {props.open ? (
        <p className="field__hint">
          Any teammate can find and join this channel. New members read messages from joining
          onward.
        </p>
      ) : null}
    </>
  );
}

function NameField(props: {
  readonly channel?: boolean;
  readonly value: string;
  readonly onChange: (value: string) => void;
}): ReactElement {
  return (
    <label className="tmc__why">
      Name
      <input
        name="name"
        maxLength={80}
        pattern={props.channel ? '[a-zA-Z0-9-]{1,80}' : undefined}
        title={props.channel ? 'Use letters, numbers and hyphens.' : undefined}
        value={props.value}
        onChange={(event) => {
          props.onChange(event.target.value);
        }}
      />
    </label>
  );
}

function FormButtons(props: {
  readonly label: string;
  readonly disabled: boolean;
  readonly onCancel: () => void;
}): ReactElement {
  return (
    <>
      <button type="submit" className="btn btn--primary btn--sm" disabled={props.disabled}>
        {props.label}
      </button>
      <button type="button" className="btn btn--sm tmc__cancel" onClick={props.onCancel}>
        Cancel
      </button>
    </>
  );
}

export function Rename(props: {
  readonly group: GroupThread;
  readonly onGroup: Act;
  readonly onClose: () => void;
}): ReactElement {
  const [name, setName] = useState(props.group.name);
  const said = name.trim();
  return (
    <form
      className="tmc__renaming"
      onSubmit={(event) => {
        event.preventDefault();
        if (said === '') return;
        props.onGroup({ do: 'rename', id: props.group.id, name: said });
        props.onClose();
      }}
    >
      <NameField value={name} onChange={setName} />
      <FormButtons label="Rename" disabled={said === ''} onCancel={props.onClose} />
    </form>
  );
}
