// SPDX-License-Identifier: AGPL-3.0-only
//
// The grant screen's two small menus: the scope picker, each choice with a
// plain line under it, and Bulk select. Neither sends anything.

import { useState, type ReactElement } from 'react';
import { Button } from '@launchastro/ui';

export const SCOPES = [
  { id: 'business', name: 'Whole business', line: 'Everything in the business, now and later.' },
  { id: 'clients', name: 'Specific clients', line: 'Only the clients you pick below.' },
] as const;
export type Scope = (typeof SCOPES)[number]['id'];

/** A small menu under a button, closed once a choice is made or on Escape. */
function Menu<Id extends string>(props: {
  readonly label: string;
  readonly mark: string;
  readonly role: 'listbox' | 'menu';
  readonly items: readonly { readonly id: Id; readonly name: string; readonly line?: string }[];
  readonly onPick: (id: Id) => void;
}): ReactElement {
  const [open, setOpen] = useState(false);
  const pick = (id: Id): void => {
    setOpen(false);
    props.onPick(id);
  };
  return (
    <div className="sel">
      <Button variant="secondary" onClick={() => setOpen(!open)}>
        {`${props.label} ▾`}
      </Button>
      {open ? (
        <ul className="menu menu--select" role={props.role}>
          {props.items.map((item) => (
            <li
              key={item.id}
              role={props.role === 'listbox' ? 'option' : 'menuitem'}
              tabIndex={0}
              className="menu__opt"
              {...{ [`data-${props.mark}`]: item.id }}
              onClick={() => pick(item.id)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') pick(item.id);
                if (event.key === 'Escape') setOpen(false);
              }}
            >
              <span>
                <strong>{item.name}</strong>
                {item.line === undefined ? null : (
                  <>
                    <br />
                    <span className="card__sub">{item.line}</span>
                  </>
                )}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

export function ScopePicker(props: {
  readonly scope: Scope;
  readonly onScope: (scope: Scope) => void;
}): ReactElement {
  const current = SCOPES.find((each) => each.id === props.scope) ?? SCOPES[0];
  return (
    <div className="stack" data-scope-picker>
      <div className="btnrow">
        <Menu
          label={current.name}
          mark="scope-option"
          role="listbox"
          items={SCOPES}
          onPick={props.onScope}
        />
      </div>
      <p className="card__sub">{current.line}</p>
    </div>
  );
}

export type BulkPick = 'read' | 'clear' | 'staff';

const PICKS: readonly { readonly id: BulkPick; readonly name: string }[] = [
  { id: 'read', name: 'View everywhere' },
  { id: 'clear', name: 'Clear choices' },
  { id: 'staff', name: 'Give the staff set in one step' },
];

export function Bulk(props: { readonly onPick: (pick: BulkPick) => void }): ReactElement {
  return (
    <div data-bulk>
      <Menu
        label="Bulk select"
        mark="bulk-option"
        role="menu"
        items={PICKS}
        onPick={props.onPick}
      />
    </div>
  );
}
