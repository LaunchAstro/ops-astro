// SPDX-License-Identifier: AGPL-3.0-only
// One contact, with in-place editing. Done sends changed lines at the revision
// the boxes opened on; a refused or unanswered write leaves the draft open for
// retry. A contact changed elsewhere meanwhile is shown under the boxes, which
// keep what was typed (#3815): the server refuses the first Done as stale, and
// one pressed after that is a choice to save over the contact as shown. Only
// that refusal moves the revision: a lost answer is sent again as it was
// (#3356). Archiving the client closes the boxes for good. The edit is held in
// `held-contacts.ts`, above the record's read, and only drawn here (#4197).
import type { ReactElement, ReactNode } from 'react';
import { ContactBoxes, changedLines, type ContactCard, type Draft } from './contact-boxes.tsx';
import type { ContactWrite } from './contact-write.ts';
import { changeEdit, type ContactsHold, type HeldEdit } from './held-contacts.ts';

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
    <>
      <h4 className="contact-card__name">{card.name}</h4>
      {card.role === null && !card.isMain ? null : (
        <p className="contact-card__role" data-main={card.isMain ? '' : undefined}>
          {[card.role, card.isMain ? 'main contact' : null].filter(Boolean).join(' · ')}
        </p>
      )}
      {card.email === null ? null : (
        <a className="contact-card__link" href={`mailto:${card.email}`}>
          {card.email}
        </a>
      )}
      {card.phone === null ? null : (
        <a className="contact-card__link" href={telOf(card.phone)}>
          {card.phone}
        </a>
      )}
      {card.lines.map((line) =>
        line.value === null ? null : (
          <p className="contact-card__line" key={line.key}>
            <span>{line.label}: </span>
            {line.value}
          </p>
        ),
      )}
    </>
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
    <div className="contact-card__actions">
      {props.card.isMain ? null : (
        <button
          className="contact-card__action"
          type="button"
          data-contact-make-main
          disabled={busy}
          onClick={props.onMain}
        >
          ★ Make main
        </button>
      )}
      <button
        className="contact-card__action"
        type="button"
        data-contact-edit
        disabled={busy}
        onClick={props.onEdit}
      >
        ✎ Edit
      </button>
      <button
        className="contact-card__action contact-card__remove"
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

/** The contact as somebody else has saved it, under the boxes still being typed in. */
const ChangedElsewhere = ({ card }: { readonly card: ContactCard }): ReactElement => (
  <div role="status" data-contact-changed>
    <p className="card__sub">
      This contact was changed elsewhere while you were editing. What you typed is still here. It
      now reads:
    </p>
    <CardView card={card} />
  </div>
);

function CardEdit(props: {
  readonly card: ContactCard;
  readonly edit: HeldEdit;
  readonly busy: boolean;
  readonly onType: (key: string, value: string) => void;
  readonly onDone: () => void;
  readonly onCancel: () => void;
}): ReactElement {
  const { card, edit } = props;
  return (
    <div className="contact-card__edit">
      <ContactBoxes
        scope={card.personId}
        lines={card.lines}
        draft={edit.draft}
        locked={props.busy}
        onChange={props.onType}
      />
      <div className="contact-card__actions">
        <button
          className="contact-card__action"
          type="button"
          data-contact-done
          disabled={props.busy}
          onClick={props.onDone}
        >
          ✓ Done
        </button>
        <button
          className="contact-card__action"
          type="button"
          data-contact-cancel
          onClick={props.onCancel}
        >
          Cancel
        </button>
      </div>
      {card.revision === edit.opened.revision ? null : <ChangedElsewhere card={card} />}
    </div>
  );
}

/** The boxes of an open edit; Done sends the changed lines. */
function CardEditing(props: {
  readonly clientId: string;
  readonly card: ContactCard;
  readonly edit: HeldEdit;
  readonly hold: ContactsHold;
  readonly onChanged: () => void;
}): ReactElement {
  const { card, edit, hold } = props;
  const change = (next: (held: HeldEdit) => HeldEdit | null): void => {
    changeEdit(hold, card.personId, next);
  };
  const close = (): void => {
    change(() => null);
  };
  const done = (): void => {
    const changed = changedLines(draftOf(edit.opened), edit.draft);
    if (Object.keys(changed).length === 0) {
      close();
      return;
    }
    // After a stale refusal, one press saves over the contact as now shown.
    const revision = edit.stale ? card.revision : edit.against;
    change((held) => ({ ...held, against: revision, stale: false }));
    const body = { clientRecordId: props.clientId, recordId: card.personId, fields: changed };
    const saved = (): void => {
      close();
      props.onChanged();
    };
    hold.write.send('record.update', body, saved, revision, (refusal) => {
      if (refusal.code !== 'VERSION_STALE') return;
      change((held) => ({ ...held, stale: true }));
      // Nothing newer is drawn yet: read it, so the next Done is over what is shown.
      if (card.revision === revision) props.onChanged();
    });
  };
  return (
    <CardEdit
      card={card}
      edit={edit}
      busy={hold.write.busy}
      onType={(key, value) => {
        change((held) => ({ ...held, draft: { ...held.draft, [key]: value } }));
      }}
      onDone={done}
      onCancel={close}
    />
  );
}

export function PersonCard(props: {
  readonly clientId: string;
  readonly card: ContactCard;
  readonly archived: boolean;
  readonly hold: ContactsHold;
  readonly onChanged: () => void;
  /** The client login's line for this contact: who holds it, or Give login. */
  readonly login?: ReactNode;
}): ReactElement {
  const { card, clientId, hold } = props;
  const { write } = hold;
  const held = props.archived ? null : hold.held.edit;
  const edit = held?.opened.personId === card.personId ? held : null;
  const target = { recordId: clientId, contactRecordId: card.personId };
  return (
    <article className="contact-card" data-contact={card.personId} aria-label={card.name}>
      {edit === null ? (
        <CardView card={card} />
      ) : (
        <CardEditing
          clientId={clientId}
          card={card}
          edit={edit}
          hold={hold}
          onChanged={props.onChanged}
        />
      )}
      {edit === null ? props.login : null}
      {props.archived || edit !== null ? null : (
        <CardControls
          card={card}
          write={write}
          onEdit={() => {
            hold.change(() => ({
              edit: { opened: card, draft: draftOf(card), against: card.revision, stale: false },
            }));
          }}
          onMain={() => {
            write.send('record.set_main_contact', target, props.onChanged);
          }}
          onRemove={() => {
            write.send('record.unlink', target, props.onChanged);
          }}
        />
      )}
    </article>
  );
}
