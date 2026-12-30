// SPDX-License-Identifier: AGPL-3.0-only
import { useState, type KeyboardEvent, type ReactElement } from 'react';

interface Option {
  readonly id: string;
  readonly label: string;
  readonly onSelect: () => void;
}

/** The owner clears the draft only after a successful write. */
export function useTagPicker() {
  const [typed, setTyped] = useState('');
  const [open, setOpen] = useState(false);
  const [marked, mark] = useState(0);
  const type = (text: string): void => {
    setTyped(text);
    mark(0);
  };
  const choose = (option: Option): void => {
    setOpen(false);
    option.onSelect();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>, options: readonly Option[]): void => {
    if (event.key === 'Escape' && open) {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      mark(Math.max(0, Math.min(marked + step, options.length - 1)));
    } else if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
      event.preventDefault();
      const option = options[marked];
      if (option !== undefined) choose(option);
    }
  };
  return { typed, type, open, setOpen, marked, choose, onKeyDown };
}

interface Props {
  readonly prefix: 'panel-tag' | 'client-tag';
  /** What the ids start with, where the same picker is drawn twice; else `prefix`. */
  readonly ids?: string;
  readonly menuLabel: string;
  readonly empty: boolean;
  readonly busy: boolean;
  readonly field: ReturnType<typeof useTagPicker>;
  readonly options: readonly Option[];
  readonly onFocus: () => void;
  readonly onType?: () => void;
}

export function TagPicker({ prefix, ids = prefix, field, options, ...props }: Props): ReactElement {
  const menuId = `${ids}-menu`;
  return (
    <>
      <input
        id={`${ids}-input`}
        className="input"
        role="combobox"
        aria-label="Add a tag"
        aria-expanded={options.length > 0}
        aria-controls={menuId}
        aria-autocomplete="list"
        placeholder={props.empty ? 'Add a tag…' : 'Add another…'}
        disabled={props.busy}
        value={field.typed}
        onFocus={() => {
          field.setOpen(true);
          props.onFocus();
        }}
        onBlur={() => field.setOpen(false)}
        onChange={(event) => {
          field.type(event.target.value);
          field.setOpen(true);
          props.onType?.();
        }}
        onKeyDown={(event) => field.onKeyDown(event, options)}
      />
      {options.length === 0 ? null : (
        <ul id={menuId} className="menu menu--select" role="listbox" aria-label={props.menuLabel}>
          {options.map((option, index) => (
            <li
              key={option.id}
              className="menu__opt"
              role="option"
              aria-selected={index === field.marked}
              data-tag-row={prefix === 'panel-tag' ? option.id : undefined}
              data-client-tag-row={prefix === 'client-tag' ? option.id : undefined}
              // Keep focus on the input so blur cannot dismiss the menu before the click.
              onMouseDown={(event) => event.preventDefault()}
              // oxlint-disable-next-line jsx-a11y/click-events-have-key-events
              onClick={() => field.choose(option)}
            >
              {option.label}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
