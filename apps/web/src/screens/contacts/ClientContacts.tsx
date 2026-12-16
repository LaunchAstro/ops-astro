// SPDX-License-Identifier: AGPL-3.0-only
// Contact chips and one open card, with the existing contact commands.
// An unanswered write keeps its operation id through useContactWrite.
import { useState, type ReactElement } from 'react';
import { Button } from '@launchastro/ui';
import '../../styles/client-contacts.css';
import { ContactBoxes, filledLines, type Draft } from './contact-boxes.tsx';
import { PersonCard } from './PersonCard.tsx';
import { ContactChips } from './contact-chips.tsx';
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
        <Button variant="text" onClick={props.onClose}>
          Cancel
        </Button>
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

interface ContactsProps {
  readonly clientId: string;
  readonly contacts: readonly ContactCard[];
  readonly archived: boolean;
  readonly send: ContactSend;
  readonly newOperationId: () => string;
  readonly onChanged: () => void;
}

function ContactsBody(props: ContactsProps): ReactElement {
  const write = useContactWrite(props.send, props.newOperationId);
  const [selected, setSelected] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const visible = expanded ? props.contacts : props.contacts.slice(0, 3);
  const selectedCard = visible.find((card) => card.personId === selected);
  return (
    <section className="clbook__contacts" aria-label="Contacts" data-client-contacts>
      {props.contacts.length === 0 ? <p className="card__sub">No contacts yet.</p> : null}
      <ContactChips
        contacts={visible}
        selected={selected}
        expanded={expanded}
        canFold={props.contacts.length > 3}
        busy={write.busy}
        onSelect={setSelected}
        onFold={() => {
          if (expanded && !props.contacts.slice(0, 3).some((card) => card.personId === selected)) {
            setSelected(null);
          }
          setExpanded(!expanded);
        }}
      />
      {selectedCard === undefined ? null : (
        <PersonCard
          key={`${selectedCard.personId}:${String(selectedCard.revision)}`}
          clientId={props.clientId}
          card={selectedCard}
          archived={props.archived}
          write={write}
          onChanged={props.onChanged}
        />
      )}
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

export function ClientContacts(props: ContactsProps): ReactElement {
  return <ContactsBody key={props.clientId} {...props} />;
}
