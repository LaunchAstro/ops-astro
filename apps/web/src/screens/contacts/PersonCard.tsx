// SPDX-License-Identifier: AGPL-3.0-only
// One contact, with in-place editing. Done sends changed lines at the revision
// the boxes opened on; a refused or unanswered write leaves the draft open for
// retry. A contact changed elsewhere meanwhile is shown under the boxes, which
// keep what was typed (#3815): the server refuses the first Done as stale, and
// one pressed after that is a choice to save over the contact as shown. Only
// that refusal moves the revision: a lost answer is sent again as it was
// (#3356). Archiving the client closes the boxes for good.
import { useState, type ReactElement, type ReactNode } from 'react';
import { ContactBoxes, changedLines, type ContactCard, type Draft } from './contact-boxes.tsx';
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

/** The revision Done saves against: the one opened on, until the server calls it stale. */
function useSavedAgainst(card: ContactCard) {
  const [against, setAgainst] = useState(card.revision);
  const [stale, setStale] = useState(false);
  return {
    /** For one press of Done: after a stale refusal, over the contact as now shown. */
    take: (): number => {
      const revision = stale ? card.revision : against;
      setAgainst(revision);
      setStale(false);
      return revision;
    },
    stale: (): void => {
      setStale(true);
    },
  };
}

function CardEdit(props: {
  readonly card: ContactCard;
  readonly write: ContactWrite;
  readonly onDone: (
    changed: Readonly<Record<string, string | null>>,
    revision: number,
    onStale: () => void,
  ) => void;
  readonly onCancel: () => void;
}): ReactElement {
  const { card } = props;
  const [opened] = useState(card);
  const revision = useSavedAgainst(card);
  const [draft, setDraft] = useState<Draft>(() => draftOf(opened));
  return (
    <div className="contact-card__edit">
      <ContactBoxes
        scope={card.personId}
        lines={card.lines}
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
          data-contact-done
          disabled={props.write.busy}
          onClick={() => {
            props.onDone(changedLines(draftOf(opened), draft), revision.take(), revision.stale);
          }}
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
      {card.revision === opened.revision ? null : <ChangedElsewhere card={card} />}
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
  readonly onStale: () => void;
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
      onDone={(changed, revision, onStale) => {
        if (Object.keys(changed).length === 0) {
          props.onEditing(false);
          return;
        }
        const body = { clientRecordId: props.clientId, recordId: card.personId, fields: changed };
        write.send('record.update', body, props.onSaved, revision, (refusal) => {
          if (refusal.code !== 'VERSION_STALE') return;
          onStale();
          // Nothing newer is drawn yet: read it, so the next Done is over what is shown.
          if (card.revision === revision) props.onStale();
        });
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
  /** The client login's line for this contact: who holds it, or Give login. */
  readonly login?: ReactNode;
}): ReactElement {
  const { card, clientId, write } = props;
  const [editing, setEditing] = useState(false);
  if (props.archived && editing) setEditing(false);
  const target = { recordId: clientId, contactRecordId: card.personId };
  return (
    <article className="contact-card" data-contact={card.personId} aria-label={card.name}>
      <CardBody
        clientId={clientId}
        card={card}
        editing={editing}
        write={write}
        onEditing={setEditing}
        onSaved={() => {
          setEditing(false);
          props.onChanged();
        }}
        onStale={props.onChanged}
      />
      {editing ? null : props.login}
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
    </article>
  );
}
