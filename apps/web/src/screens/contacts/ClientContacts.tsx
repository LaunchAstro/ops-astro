// SPDX-License-Identifier: AGPL-3.0-only
//
// A CLIENT RECORD'S CONTACTS (#2644; MP-7-9, CS-7.10, CS-7.11): each contact's
// card, the main contact first, as `record.get` lists them, and Add contact.
// Adding sends `record.create` of a person with the lines filled in; the card
// controls are `PersonCard.tsx`'s. Every write is one attempt with its own
// operation id, kept until an answer comes (`contact-write.ts`). The record
// reads again after each applied write, so the list is always the server's.
// An archived client's contacts read and offer no control.
//
// The writes go through `send`, which the record view gives as its operations
// client's `mutate`, so this screen holds no client of its own and nothing of
// it outlives a business or person switch: the record view is keyed on the
// grant and drops it.

import { useState, type ReactElement } from 'react';
import { ContactBoxes, filledLines, type Draft } from './contact-boxes.tsx';
import { PersonCard } from './PersonCard.tsx';
import { useContactWrite, type ContactSend, type ContactWrite } from './contact-write.ts';

export type { ContactSend } from './contact-write.ts';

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

/** The person type's line labels: from any card, or the core three before the first contact. */
function typeLines(contacts: readonly ContactCard[]): readonly { key: string; label: string }[] {
  return (
    contacts[0]?.lines ?? [
      { key: 'job_title', label: 'Job title' },
      { key: 'how_to_reach', label: 'How to reach them' },
      { key: 'photo', label: 'Photo' },
    ]
  );
}

function AddContact(props: {
  readonly clientId: string;
  readonly lines: readonly { key: string; label: string }[];
  readonly write: ContactWrite;
  readonly onClose: () => void;
  readonly onChanged: () => void;
}): ReactElement {
  const [draft, setDraft] = useState<Draft>({});
  return (
    <div className="taskform" data-contact-new>
      <ContactBoxes
        scope="new"
        lines={props.lines}
        draft={draft}
        locked={props.write.busy}
        onChange={(key, value) => {
          setDraft((before) => ({ ...before, [key]: value }));
        }}
      />
      <div className="form__actions">
        <button
          className="btn btn--secondary btn--sm"
          type="button"
          data-contact-save
          disabled={props.write.busy}
          onClick={() => {
            const body = {
              type: 'person',
              clientRecordId: props.clientId,
              fields: filledLines(draft),
            };
            props.write.send('record.create', body, () => {
              props.onClose();
              props.onChanged();
            });
          }}
        >
          Save contact
        </button>
        <button className="btn btn--text btn--sm" type="button" onClick={props.onClose}>
          Cancel
        </button>
      </div>
    </div>
  );
}

/** Add contact, or its boxes once pressed. */
function AddArea(props: {
  readonly clientId: string;
  readonly contacts: readonly ContactCard[];
  readonly write: ContactWrite;
  readonly onChanged: () => void;
}): ReactElement {
  const [adding, setAdding] = useState(false);
  return adding ? (
    <AddContact
      clientId={props.clientId}
      lines={typeLines(props.contacts)}
      write={props.write}
      onClose={() => {
        setAdding(false);
      }}
      onChanged={props.onChanged}
    />
  ) : (
    <button
      className="btn btn--secondary btn--sm"
      type="button"
      data-contact-add
      onClick={() => {
        setAdding(true);
      }}
    >
      Add contact
    </button>
  );
}

export function ClientContacts(props: {
  readonly clientId: string;
  readonly contacts: readonly ContactCard[];
  readonly archived: boolean;
  readonly send: ContactSend;
  readonly newOperationId: () => string;
  readonly onChanged: () => void;
}): ReactElement {
  const write = useContactWrite(props.send, props.newOperationId);
  return (
    <section className="clbook__contacts" aria-label="Contacts" data-client-contacts>
      <h3 className="card__title">Contacts</h3>
      {props.contacts.length === 0 ? <p className="card__sub">No contacts yet.</p> : null}
      <ul className="clbook__list">
        {props.contacts.map((card) => (
          <PersonCard
            key={`${card.personId}:${String(card.revision)}`}
            clientId={props.clientId}
            card={card}
            archived={props.archived}
            write={write}
            onChanged={props.onChanged}
          />
        ))}
      </ul>
      {write.because === null ? null : (
        <p className="card__sub" role="alert">
          {write.because}
        </p>
      )}
      {props.archived ? null : (
        <AddArea
          clientId={props.clientId}
          contacts={props.contacts}
          write={write}
          onChanged={props.onChanged}
        />
      )}
    </section>
  );
}
