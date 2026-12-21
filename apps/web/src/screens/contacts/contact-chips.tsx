// SPDX-License-Identifier: AGPL-3.0-only
import type { ReactElement, ReactNode } from 'react';
import type { ContactCard } from './contact-boxes.tsx';

function Chip(props: {
  readonly card: ContactCard;
  readonly selected: boolean;
  readonly busy: boolean;
  readonly onSelect: (id: string | null) => void;
}): ReactElement {
  const { card } = props;
  return (
    <button
      className="contact-chip"
      type="button"
      data-contact-chip={card.personId}
      aria-label={card.isMain ? `${card.name}, main contact` : card.name}
      aria-pressed={props.selected}
      disabled={props.busy}
      onClick={() => {
        props.onSelect(props.selected ? null : card.personId);
      }}
    >
      {card.isMain ? (
        <span className="contact-chip__star" aria-hidden="true">
          ★{' '}
        </span>
      ) : null}
      {card.name}
    </button>
  );
}

export function ContactChips(props: {
  readonly contacts: readonly ContactCard[];
  readonly selected: string | null;
  readonly expanded: boolean;
  readonly canFold: boolean;
  readonly busy: boolean;
  readonly onSelect: (id: string | null) => void;
  readonly onFold: () => void;
  /** Chips after the contacts and Show more: Add contact, and a login holder's. */
  readonly children?: ReactNode;
}): ReactElement {
  return (
    <div className="contact-chips" aria-label="Choose a contact">
      {props.contacts.map((card) => (
        <Chip
          key={card.personId}
          card={card}
          selected={card.personId === props.selected}
          busy={props.busy}
          onSelect={props.onSelect}
        />
      ))}
      {props.canFold ? (
        <button
          className="contact-more"
          type="button"
          data-contact-more
          aria-expanded={props.expanded}
          disabled={props.busy}
          onClick={props.onFold}
        >
          {props.expanded ? 'Show fewer' : 'Show more'}
        </button>
      ) : null}
      {props.children}
    </div>
  );
}
