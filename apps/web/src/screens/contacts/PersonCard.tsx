// SPDX-License-Identifier: AGPL-3.0-only
//
// ONE CONTACT'S CARD (CS-7.10 to CS-7.12; CR-23, CR-24): their name, role and
// the main-contact mark, email and phone as mail and phone links, and the
// person type's lines with their labels. Edit opens every line's box; Done
// sends the changed lines as one `record.update` against the revision the
// card was read at, Cancel throws them away. Make main moves the mark here;
// Remove ends the link and keeps the person. A refusal shows in the server's
// words and the boxes stay open. An archived client's card offers no control.

import { useState, type ReactElement } from 'react';
import { ContactBoxes, changedLines, type Draft } from './contact-boxes.tsx';
import type { ContactCard } from './ClientContacts.tsx';
import type { ContactWrite } from './contact-write.ts';

/** The card as boxes start: every line's current value, or empty. */
function draftOf(card: ContactCard): Draft {
  const start: Record<string, string> = {
    name: card.name,
    email: card.email ?? '',
    phone: card.phone ?? '',
    role: card.role ?? '',
  };
  for (const line of card.lines) start[line.key] = line.value ?? '';
  return start;
}

const telOf = (phone: string): string => `tel:${phone.replaceAll(/[^\d+]/gu, '')}`;

function CardView(props: { readonly card: ContactCard }): ReactElement {
  const { card } = props;
  return (
    <dl className="tf__grid">
      {card.role === null ? null : (
        <div className="tf__row">
          <dt className="tf__k">Role</dt>
          <dd className="clbook__fact">{card.role}</dd>
        </div>
      )}
      {card.email === null ? null : (
        <div className="tf__row">
          <dt className="tf__k">Email</dt>
          <dd className="clbook__fact">
            <a href={`mailto:${card.email}`}>{card.email}</a>
          </dd>
        </div>
      )}
      {card.phone === null ? null : (
        <div className="tf__row">
          <dt className="tf__k">Phone</dt>
          <dd className="clbook__fact">
            <a href={telOf(card.phone)}>{card.phone}</a>
          </dd>
        </div>
      )}
      {card.lines.map((line) =>
        line.value === null ? null : (
          <div className="tf__row" key={line.key}>
            <dt className="tf__k">{line.label}</dt>
            <dd className="clbook__fact">{line.value}</dd>
          </div>
        ),
      )}
    </dl>
  );
}

function CardControls(props: {
  readonly card: ContactCard;
  readonly write: ContactWrite;
  readonly onEdit: () => void;
  readonly onMain: () => void;
  readonly onRemove: () => void;
}): ReactElement {
  const { busy } = props.write;
  return (
    <div className="form__actions">
      <button
        className="btn btn--secondary btn--sm"
        type="button"
        data-contact-edit
        disabled={busy}
        onClick={props.onEdit}
      >
        ✎ Edit
      </button>
      {props.card.isMain ? null : (
        <button
          className="btn btn--secondary btn--sm"
          type="button"
          data-contact-make-main
          disabled={busy}
          onClick={props.onMain}
        >
          ★ Make main
        </button>
      )}
      <button
        className="btn btn--text btn--sm"
        type="button"
        data-contact-remove
        disabled={busy}
        onClick={props.onRemove}
      >
        Remove
      </button>
    </div>
  );
}

function CardEdit(props: {
  readonly card: ContactCard;
  readonly write: ContactWrite;
  readonly onDone: (changed: Readonly<Record<string, string | null>>) => void;
  readonly onCancel: () => void;
}): ReactElement {
  const { card } = props;
  const [draft, setDraft] = useState<Draft>(() => draftOf(card));
  return (
    <div className="taskform">
      <ContactBoxes
        scope={card.personId}
        lines={card.lines}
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
          data-contact-done
          disabled={props.write.busy}
          onClick={() => {
            props.onDone(changedLines(draftOf(card), draft));
          }}
        >
          ✓ Done
        </button>
        <button
          className="btn btn--text btn--sm"
          type="button"
          data-contact-cancel
          onClick={props.onCancel}
        >
          Cancel
        </button>
      </div>
    </div>
  );
}

/** The card's lines, or their boxes while editing; Done sends the changed lines. */
function CardBody(props: {
  readonly clientId: string;
  readonly card: ContactCard;
  readonly editing: boolean;
  readonly write: ContactWrite;
  readonly onEditing: (editing: boolean) => void;
  readonly onSaved: () => void;
}): ReactElement {
  const { card, write } = props;
  if (!props.editing) return <CardView card={card} />;
  return (
    <CardEdit
      card={card}
      write={write}
      onCancel={() => {
        props.onEditing(false);
      }}
      onDone={(changed) => {
        if (Object.keys(changed).length === 0) {
          props.onEditing(false);
          return;
        }
        const body = { clientRecordId: props.clientId, recordId: card.personId, fields: changed };
        write.send('record.update', body, props.onSaved, card.revision);
      }}
    />
  );
}

export function PersonCard(props: {
  readonly clientId: string;
  readonly card: ContactCard;
  readonly archived: boolean;
  readonly write: ContactWrite;
  readonly onChanged: () => void;
}): ReactElement {
  const { card, clientId, write } = props;
  const [editing, setEditing] = useState(false);
  const target = { recordId: clientId, contactRecordId: card.personId };
  return (
    <li className="card" data-contact={card.personId}>
      <h3 className="card__title">{card.name}</h3>
      {card.isMain ? (
        <p className="card__sub" data-main>
          ★ Main contact
        </p>
      ) : null}
      <CardBody
        clientId={clientId}
        card={card}
        editing={editing && !props.archived}
        write={write}
        onEditing={setEditing}
        onSaved={() => {
          setEditing(false);
          props.onChanged();
        }}
      />
      {props.archived || editing ? null : (
        <CardControls
          card={card}
          write={write}
          onEdit={() => {
            setEditing(true);
          }}
          onMain={() => {
            write.send('record.set_main_contact', target, props.onChanged);
          }}
          onRemove={() => {
            write.send('record.unlink', target, props.onChanged);
          }}
        />
      )}
    </li>
  );
}
