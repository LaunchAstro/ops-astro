// SPDX-License-Identifier: AGPL-3.0-only
// Contact chips and one open card, with the existing contact commands, as the
// Hub mockup's people row: the chips, Show more, and Add contact at the end of
// the row (on its own when there are none). Add contact opens its boxes below
// the row, where a chosen contact's card opens. A login slot draws in each
// card, and a chip for a login holder the list leaves out.
// An unanswered write keeps its operation id through useContactWrite.
import { useState, type ReactElement, type ReactNode } from 'react';
import '../../styles/client-contacts.css';
import { ContactBoxes, filledLines, type ContactCard, type Draft } from './contact-boxes.tsx';
import { PersonCard } from './PersonCard.tsx';
import { ContactChips } from './contact-chips.tsx';
import { useContactWrite, type ContactSend, type ContactWrite } from './contact-write.ts';

export type { ContactCard, ContactSend };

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
    <div className="contact-card contact-card__edit" data-contact-new>
      <ContactBoxes
        scope="new"
        lines={props.lines}
        draft={draft}
        locked={props.write.busy}
        onChange={(key, value) => {
          setDraft((before) => ({ ...before, [key]: value }));
        }}
      />
      <div className="contact-card__actions">
        <button
          className="contact-card__action"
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
        <button className="contact-card__action" type="button" onClick={props.onClose}>
          Cancel
        </button>
      </div>
    </div>
  );
}

interface ContactsProps {
  readonly clientId: string;
  readonly contacts: readonly ContactCard[];
  readonly archived: boolean;
  readonly send: ContactSend;
  readonly newOperationId: () => string;
  readonly onChanged: () => void;
  /** The client login's line in a contact's card, if the reader may see it. */
  readonly loginFor?: (card: ContactCard) => ReactNode;
  /** A login holder the contacts list leaves out, drawn as one more chip. */
  readonly loginHolder?: { readonly name: string; readonly body: ReactNode } | null;
}

const HOLDER = 'login-holder';

/** After the contacts: a login holder the list leaves out, then Add contact. */
function MoreChips(props: {
  readonly holder: ContactsProps['loginHolder'];
  readonly holderOpen: boolean;
  readonly archived: boolean;
  readonly adding: boolean;
  readonly busy: boolean;
  readonly onHolder: () => void;
  readonly onAdd: () => void;
}): ReactElement {
  return (
    <>
      {props.holder === null || props.holder === undefined ? null : (
        <button
          className="contact-chip"
          type="button"
          data-login-holder
          aria-pressed={props.holderOpen}
          onClick={props.onHolder}
        >
          {props.holder.name}
        </button>
      )}
      {props.archived ? null : (
        <button
          className="contact-chip contact-chip--add"
          type="button"
          data-contact-add
          aria-expanded={props.adding}
          disabled={props.busy}
          onClick={props.onAdd}
        >
          + Add contact
        </button>
      )}
    </>
  );
}

/** Below the chips: the chosen contact's card, the login holder's, Add contact's boxes, a refusal. */
function OpenCards(
  props: ContactsProps & {
    readonly write: ContactWrite;
    readonly selected: string | null;
    readonly adding: boolean;
    readonly onAdded: () => void;
  },
): ReactElement {
  const { write } = props;
  // Among all of them: one a new contact moved out of the first three stays open, and its edit.
  const card = props.contacts.find((each) => each.personId === props.selected);
  const holder = props.loginHolder ?? null;
  return (
    <>
      {card === undefined ? null : (
        <PersonCard
          key={card.personId}
          clientId={props.clientId}
          card={card}
          archived={props.archived}
          write={write}
          onChanged={props.onChanged}
          login={props.loginFor?.(card)}
        />
      )}
      {holder === null || props.selected !== HOLDER ? null : (
        <article className="contact-card" aria-label={holder.name}>
          <h4 className="contact-card__name">{holder.name}</h4>
          {holder.body}
        </article>
      )}
      {props.adding ? (
        <AddContact
          clientId={props.clientId}
          lines={typeLines(props.contacts)}
          write={write}
          onClose={props.onAdded}
          onChanged={props.onChanged}
        />
      ) : null}
      {write.because === null ? null : (
        <p className="card__sub" role="alert">
          {write.because}
        </p>
      )}
    </>
  );
}

function ContactsBody(props: ContactsProps): ReactElement {
  const write = useContactWrite(props.send, props.newOperationId);
  const [selected, setSelected] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  // Add contact's boxes stay open beside a chosen card, so a typed draft is never dropped.
  const [adding, setAdding] = useState(false);
  if (props.archived && adding) setAdding(false);
  const visible = expanded ? props.contacts : props.contacts.slice(0, 3);
  return (
    <section className="clbook__contacts" aria-label="Contacts" data-client-contacts>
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
      >
        <MoreChips
          holder={props.loginHolder ?? null}
          holderOpen={selected === HOLDER}
          archived={props.archived}
          adding={adding}
          busy={write.busy}
          onHolder={() => {
            setSelected(selected === HOLDER ? null : HOLDER);
          }}
          onAdd={() => {
            setAdding(!adding);
          }}
        />
      </ContactChips>
      <OpenCards
        {...props}
        write={write}
        selected={selected}
        adding={adding}
        onAdded={() => {
          setAdding(false);
        }}
      />
    </section>
  );
}

export function ClientContacts(props: ContactsProps): ReactElement {
  return <ContactsBody key={props.clientId} {...props} />;
}
