// SPDX-License-Identifier: AGPL-3.0-only
//
// More details on the client card (DOCK.md section 3): every fact
// without a place of its own on the card, a field the business adds included,
// folded away until asked for. Each reads by its format with its earlier
// values where the record keeps them, and while the pencil is on each is its
// box in place (`edit-facts.tsx`).
//
// For a reader holding `billing:manage`, the client's Xero contact id shows
// here read only; it is pasted and changed where it was before. Not
// showing it to other readers is how the card looks, not who may read it:
// `record.get` sends it to every internal reader the client is reached by.
//
// Below the facts and the contacts, the activity kinds (Email, Call, Meeting,
// SMS) are drawn and cannot be pressed until the activity log comes (R56).

import { useId, type ReactElement } from 'react';
import { Icon, type GlyphName } from '@launchastro/ui';
import {
  LEAD_SOURCES,
  type ClientRecordView,
  type RecordFieldView,
  type TeamMemberView,
} from '../../../../../packages/core-wire/src/index.ts';
import { HistoryOf, ValueOf } from './record-values.tsx';
import { FactBox, type FactEdit } from './edit-facts.tsx';
import { moreOf } from './card-facts.ts';

export const ACTIVITY_SOON = 'Coming with the activity log';

/** The Xero contact id's line: the id and whether Xero has checked it, or not set. */
function XeroRow(props: { readonly record: ClientRecordView }): ReactElement {
  const xero = props.record.externalIds.find((each) => each.system === 'xero');
  return (
    <div className="clcard__row" data-field="xero_contact_id">
      <dt className="clcard__fk">Xero contact id</dt>
      <dd className="clbook__fact">
        {xero === undefined ? (
          <span className="card__sub">Not set</span>
        ) : (
          <>
            <span>{xero.sourceId}</span>
            {xero.verified ? null : <span className="card__sub"> · not yet checked with Xero</span>}
          </>
        )}
      </dd>
    </div>
  );
}

/** One fact under More details: its value and earlier values, or its box while the pencil is on. */
function DetailRow(props: {
  readonly field: RecordFieldView;
  readonly team: readonly TeamMemberView[];
  readonly edit: FactEdit | null;
}): ReactElement {
  const { field, team, edit } = props;
  const offers = useId();
  // The labels a website's enquiry gets (#3344), so a lead entered by hand is counted with them.
  const sources = edit !== null && field.key === 'source';
  return (
    <div className="clcard__row" data-field={field.key}>
      <dt className="clcard__fk">{field.label}</dt>
      <dd className="clbook__fact">
        {edit === null ? (
          <ValueOf format={field.format} value={field.value} team={team} />
        ) : (
          <FactBox
            field={field}
            team={team}
            offers={sources ? offers : undefined}
            disabled={edit.busy}
            value={edit.drafts[field.key] ?? ''}
            onChange={(value) => {
              edit.setDraft(field.key, value);
            }}
          />
        )}
        {sources ? (
          <datalist id={offers}>
            {LEAD_SOURCES.map((source) => (
              <option key={source} value={source} />
            ))}
          </datalist>
        ) : null}
        {field.history === undefined ? null : (
          <HistoryOf
            label={field.label}
            format={field.format}
            history={field.history}
            team={team}
          />
        )}
      </dd>
    </div>
  );
}

export function MoreDetails(props: {
  readonly record: ClientRecordView;
  readonly team: readonly TeamMemberView[];
  readonly edit: FactEdit | null;
  readonly showsBilling: boolean;
  /** Held above the card, so opening the boxes or a save leaves it as it was. */
  readonly open: boolean;
  readonly onOpen: (open: boolean) => void;
}): ReactElement {
  const { record, open } = props;
  const id = useId();
  return (
    <div className="clcard__more">
      <button
        className="clcard__morebtn"
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => {
          props.onOpen(!open);
        }}
      >
        {open ? 'Fewer details' : 'More details'}
      </button>
      {open ? (
        <dl className="clcard__details" id={id} data-more-details>
          {moreOf(record).map((field) => (
            <DetailRow key={field.key} field={field} team={props.team} edit={props.edit} />
          ))}
          {props.showsBilling ? <XeroRow record={record} /> : null}
        </dl>
      ) : null}
    </div>
  );
}

const KINDS: readonly { readonly label: string; readonly icon: GlyphName }[] = [
  { label: 'Email', icon: 'envelope' },
  { label: 'Call', icon: 'headphones' },
  { label: 'Meeting', icon: 'calendar' },
  { label: 'SMS', icon: 'comment-alt' },
];

/** The activity kinds, drawn and not pressable until the activity log comes. */
export function ActivityKinds(): ReactElement {
  return (
    <div
      className="clcard__kinds"
      role="group"
      aria-label={`Activity: ${ACTIVITY_SOON}`}
      data-activity-kinds
    >
      {KINDS.map((kind) => (
        <button
          key={kind.label}
          className="btn btn--secondary btn--sm"
          type="button"
          disabled
          title={ACTIVITY_SOON}
        >
          <Icon name={kind.icon} size="sm" />
          {kind.label}
        </button>
      ))}
    </div>
  );
}
