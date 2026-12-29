// SPDX-License-Identifier: AGPL-3.0-only
// Contact chips and one open card, with the existing contact commands, as the
// Hub mockup's people row: the chips, Show more, and Add contact at the end of
// the row (on its own when there are none). Add contact opens its boxes below
// the row, where a chosen contact's card opens. A login slot draws in each
// card, and a chip for a login holder the list leaves out.
// An unanswered write keeps its operation id through useContactWrite. What is
// open and typed is held in `held-contacts.ts`, by the client record above its
// read where one gives its hold.
import type { ReactElement, ReactNode } from 'react';
import '../../styles/client-contacts.css';
import { ContactBoxes, filledLines, type ContactCard } from './contact-boxes.tsx';
import { PersonCard } from './PersonCard.tsx';
import { ContactChips } from './contact-chips.tsx';
import type { ContactSend } from './contact-write.ts';
import { useContactsHold, useWithdrawn, type ContactsHold } from './held-contacts.ts';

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
  readonly hold: ContactsHold;
  readonly onChanged: () => void;
}): ReactElement {
  const { held, change, write } = props.hold;
  const draft = held.added ?? {};
  const close = (): void => {
    change(() => ({ added: null }));
  };
  return (
    <div className="contact-card contact-card__edit" data-contact-new>
      <ContactBoxes
        scope="new"
        lines={props.lines}
        draft={draft}
        locked={write.busy}
        onChange={(key, value) => {
          change(({ added }) => ({ added: { ...added, [key]: value } }));
        }}
      />
      <div className="contact-card__actions">
        <button
          className="contact-card__action"
          type="button"
          data-contact-save
          disabled={write.busy}
          onClick={() => {
            const body = {
              type: 'person',
              clientRecordId: props.clientId,
              fields: filledLines(draft),
            };
            write.send('record.create', body, () => {
              close();
              props.onChanged();
            });
          }}
        >
          Save contact
        </button>
        <button className="contact-card__action" type="button" onClick={close}>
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
  /** What is open and typed, held above the read that lists the contacts. */
  readonly hold?: ContactsHold;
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
  props: ContactsProps & { readonly hold: ContactsHold; readonly adding: boolean },
): ReactElement {
  const { hold } = props;
  const { selected } = hold.held;
  // Among all of them: one a new contact moved out of the first three stays open, and its edit.
  const card = props.contacts.find((each) => each.personId === selected);
  const holder = props.loginHolder ?? null;
  return (
    <>
      {card === undefined ? null : (
        <PersonCard
          key={card.personId}
          clientId={props.clientId}
          card={card}
          archived={props.archived}
          hold={hold}
          onChanged={props.onChanged}
          login={props.loginFor?.(card)}
        />
      )}
      {holder === null || selected !== HOLDER ? null : (
        <article className="contact-card" aria-label={holder.name}>
          <h4 className="contact-card__name">{holder.name}</h4>
          {holder.body}
        </article>
      )}
      {props.adding ? (
        <AddContact
          clientId={props.clientId}
          lines={typeLines(props.contacts)}
          hold={hold}
          onChanged={props.onChanged}
        />
      ) : null}
      {hold.write.because === null ? null : (
        <p className="card__sub" role="alert">
          {hold.write.because}
        </p>
      )}
    </>
  );
}

function ContactsBody(props: ContactsProps): ReactElement {
  const own = useContactsHold(props.send, props.newOperationId);
  const hold = props.hold ?? own;
  const { held, change, write } = hold;
  const { selected, expanded } = held;
  // Add contact's boxes stay open beside a chosen card, so a typed draft is never dropped.
  const adding = !props.archived && held.added !== null;
  useWithdrawn(hold, props.contacts, props.archived);
  // Another card chosen, or none, closes the edit of the last.
  const select = (id: string | null): void => {
    change(() => ({ selected: id, edit: null }));
  };
  const visible = expanded ? props.contacts : props.contacts.slice(0, 3);
  return (
    <section className="clbook__contacts" aria-label="Contacts" data-client-contacts>
      <ContactChips
        contacts={visible}
        selected={selected}
        expanded={expanded}
        canFold={props.contacts.length > 3}
        busy={write.busy}
        onSelect={select}
        onFold={() => {
          if (expanded && !props.contacts.slice(0, 3).some((card) => card.personId === selected)) {
            select(null);
          }
          change(() => ({ expanded: !expanded }));
        }}
      >
        <MoreChips
          holder={props.loginHolder ?? null}
          holderOpen={selected === HOLDER}
          archived={props.archived}
          adding={adding}
          busy={write.busy}
          onHolder={() => {
            select(selected === HOLDER ? null : HOLDER);
          }}
          onAdd={() => {
            change(() => ({ added: adding ? null : {} }));
          }}
        />
      </ContactChips>
      <OpenCards {...props} hold={hold} adding={adding} />
    </section>
  );
}

export function ClientContacts(props: ContactsProps): ReactElement {
  return <ContactsBody key={props.clientId} {...props} />;
}
