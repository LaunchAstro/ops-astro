// SPDX-License-Identifier: AGPL-3.0-only
//
// A contact card's boxes (CS-7.10): the name, email, phone and role, then the
// person type's own lines in the order the read gives them, each with its
// label, so a line a business adds to the person type gets a box with no code
// change. Shared by Add contact and a card's Edit.

import type { ReactElement } from 'react';

/** One contact as the client's record lists them. */
export interface ContactCard {
  readonly personId: string;
  readonly name: string;
  readonly role: string | null;
  readonly isMain: boolean;
  readonly email: string | null;
  readonly phone: string | null;
  readonly revision: number;
  /** The person type's lines, in the card's order. */
  readonly lines: readonly {
    readonly key: string;
    readonly label: string;
    readonly value: string | null;
  }[];
}

export interface CardLine {
  readonly key: string;
  readonly label: string;
}

/** The lines every card carries, before the person type's own. */
export const FIXED_LINES: readonly CardLine[] = [
  { key: 'name', label: 'Name' },
  { key: 'role', label: 'Role' },
  { key: 'email', label: 'Email' },
  { key: 'phone', label: 'Phone' },
];

const INPUT_TYPE: Readonly<Record<string, string>> = { email: 'email', phone: 'tel', photo: 'url' };

export type Draft = Readonly<Record<string, string>>;

/**
 * Every line's box, ids `contact-<scope>-<key>`, in the card's order. While
 * their write waits (`locked`) they take no typing, so the answer that closes
 * them never drops text typed after the write left.
 */
export function ContactBoxes(props: {
  readonly scope: string;
  readonly lines: readonly CardLine[];
  readonly draft: Draft;
  readonly locked: boolean;
  readonly onChange: (key: string, value: string) => void;
}): ReactElement {
  return (
    <dl className="tf__grid">
      {[...FIXED_LINES, ...props.lines].map((line) => {
        const id = `contact-${props.scope}-${line.key}`;
        return (
          <div className="tf__row" key={line.key}>
            <dt className="tf__k">
              <label htmlFor={id}>{line.label}</label>
            </dt>
            <dd className="clbook__fact">
              <input
                className="tf"
                id={id}
                type={INPUT_TYPE[line.key] ?? 'text'}
                placeholder={line.label}
                value={props.draft[line.key] ?? ''}
                disabled={props.locked}
                onChange={(event) => {
                  props.onChange(line.key, event.target.value);
                }}
              />
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

/**
 * The lines that differ from where the card started, trimmed; a line emptied
 * is sent as null, which clears it (an email or phone is retired). A line in
 * `unsure` is sent though it does not differ: a save of it that got no answer
 * may be what the server holds now (#3920).
 */
export function changedLines(
  start: Draft,
  draft: Draft,
  unsure: ReadonlySet<string>,
): Readonly<Record<string, string | null>> {
  const changed: Record<string, string | null> = {};
  for (const [key, value] of Object.entries(draft)) {
    const now = value.trim();
    if (now === (start[key] ?? '').trim() && !unsure.has(key)) continue;
    changed[key] = now === '' ? null : now;
  }
  return changed;
}

/** Lines filled in on a new contact, trimmed; empty ones are left out. */
export function filledLines(draft: Draft): Readonly<Record<string, string>> {
  return Object.fromEntries(
    Object.entries(draft).flatMap(([key, value]) =>
      value.trim() === '' ? [] : [[key, value.trim()]],
    ),
  );
}
