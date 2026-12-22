// SPDX-License-Identifier: AGPL-3.0-only
//
// The client card's head (DOCK.md section 3, CR-01 to CR-15), in the Hub
// mockup's shape: the identity row (initials, name, industry and the pencil),
// the website chip, three route cards, Next up, and Engagement, Industry,
// Client since and the tags in two pairs, then More details
// (`card-details.tsx`). Package and the services are not drawn here (the
// owner moved them to tags); their stored values are left as they are.
//
// The pencil turns every fact into its box where it stands (`edit-facts.tsx`),
// each under its label, the same height as the fact it replaces: Engagement a
// choice, Industry offering the industries the book already has, the website
// in its chip. The tags change in place as soon as one is chosen.
//
// The route cards and Next up are drawn by `card-routes.tsx`.

import { useId, type ReactElement, type ReactNode } from 'react';
import { Button, Icon } from '@launchastro/ui';
import type {
  ClientRecordView,
  RecordFieldView,
  TeamMemberView,
} from '../../../../../packages/core-wire/src/index.ts';
import { FactBox, type FactEdit } from './edit-facts.tsx';
import type { ClientWork } from './card-reads.ts';
import { NextUp, Routes } from './card-routes.tsx';
import { fieldOf, industryLine, initials, monthOf, siteOf } from './card-facts.ts';

export interface CardHeadProps {
  readonly record: ClientRecordView;
  readonly team: readonly TeamMemberView[];
  readonly work: ClientWork;
  readonly industries: readonly string[];
  /** The boxes while the pencil is on; null while the facts read. */
  readonly edit: FactEdit | null;
  readonly onEdit: () => void;
  readonly onCancel: () => void;
  /** The Tags fact, drawn by the record (`tags/ClientTags.tsx`). */
  readonly tags: ReactNode;
}

/** One field's box while editing, else what `draw` makes of it. */
function Boxed(props: {
  readonly field: RecordFieldView | undefined;
  readonly edit: FactEdit | null;
  readonly team: readonly TeamMemberView[];
  readonly offers?: string | undefined;
  readonly children: ReactNode;
}): ReactElement | null {
  const { field, edit } = props;
  if (edit === null) return <>{props.children}</>;
  if (field === undefined) return null;
  return (
    <FactBox
      field={field}
      team={props.team}
      offers={props.offers}
      disabled={edit.busy}
      value={edit.drafts[field.key] ?? ''}
      onChange={(value) => {
        edit.setDraft(field.key, value);
      }}
    />
  );
}

/**
 * The pencil, shown while the identity row is hovered or holds the focus, or
 * Save and Cancel, always shown, while the boxes are open; nothing on an
 * archived client.
 */
function EditControls(props: CardHeadProps): ReactElement | null {
  const { record, edit } = props;
  if (record.archived) return null;
  if (edit === null) {
    return (
      <span className="clcard__acts">
        <button
          className="clcard__ic"
          type="button"
          aria-label={`Edit ${record.name}'s facts`}
          title="Edit facts"
          onClick={props.onEdit}
        >
          <Icon name="pencil" size="sm" />
        </button>
      </span>
    );
  }
  return (
    <span className="clcard__acts" data-editing>
      <Button variant="text" disabled={edit.busy} onClick={props.onCancel}>
        Cancel
      </Button>
      <Button variant="primary" type="submit" disabled={edit.busy}>
        Save
      </Button>
    </span>
  );
}

function Identity(props: CardHeadProps): ReactElement {
  const { record, edit } = props;
  const line = industryLine(record);
  return (
    <div className="clcard__id">
      <span className="clcard__av" aria-hidden="true">
        {initials(record.name)}
      </span>
      <div className="clcard__who">
        <h2 className="clcard__nm">{record.name}</h2>
        {/* While the pencil is on, Industry is changed in its fact below. */}
        {line === null || edit !== null ? null : <p className="clcard__ind">{line}</p>}
      </div>
      <EditControls {...props} />
    </div>
  );
}

function SiteChip(props: CardHeadProps): ReactElement | null {
  const { record, edit } = props;
  const site = siteOf(record);
  if (edit === null && site === null) return null;
  return (
    <div className="clcard__chips" data-field="website">
      {edit === null ? null : (
        <span className="clcard__chip clcard__chip--edit">
          <Icon name="globe" size="xs" />
          <Boxed field={fieldOf(record, 'website')} edit={edit} team={props.team}>
            {null}
          </Boxed>
        </span>
      )}
      {edit !== null || site === null ? null : (
        <a className="clcard__chip" href={site.href} target="_blank" rel="noopener noreferrer">
          <Icon name="globe" size="xs" />
          <span className="clcard__site">{site.label}</span>
          <Icon name="arrow-up-right-from-square" size="xs" />
        </a>
      )}
    </div>
  );
}

function Fact(props: {
  readonly fieldKey: string;
  readonly label: string;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <div className="clcard__fact" data-field={props.fieldKey}>
      <span className="clcard__fk">{props.label}</span>
      <span className="clcard__fv">{props.children}</span>
    </div>
  );
}

const notSet = <span className="clcard__none">not set</span>;

/** Engagement, Industry, Client since and the tags, in two pairs, each its box while editing. */
function HeadFacts(props: CardHeadProps & { readonly offers: string }): ReactElement {
  const { record, edit, team } = props;
  const type = fieldOf(record, 'client_type');
  const since = fieldOf(record, 'client_since');
  const box = (key: string, children: ReactNode, offers?: string) => (
    <Boxed field={fieldOf(record, key)} edit={edit} team={team} offers={offers}>
      {children}
    </Boxed>
  );
  return (
    <div className="clcard__facts">
      <div className="clcard__pair">
        <Fact fieldKey="client_type" label="Engagement">
          {box(
            'client_type',
            typeof type?.value === 'string' && type.value.trim() !== '' ? type.value : notSet,
          )}
        </Fact>
        <Fact fieldKey="industry" label={fieldOf(record, 'industry')?.label ?? 'Industry'}>
          {box('industry', industryLine(record) ?? notSet, props.offers)}
        </Fact>
      </div>
      <div className="clcard__pair">
        <Fact fieldKey="client_since" label={since?.label ?? 'Client since'}>
          {box('client_since', monthOf(since?.value) ?? notSet)}
        </Fact>
        {props.tags}
      </div>
    </div>
  );
}

/** The card's head, drawn from the record and the reads beside it. */
export function CardHead(props: CardHeadProps): ReactElement {
  const offers = useId();
  return (
    <>
      <Identity {...props} />
      <datalist id={offers}>
        {props.industries.map((industry) => (
          <option key={industry} value={industry} />
        ))}
      </datalist>
      {props.edit === null || props.edit.because === null ? null : (
        <p className="field__error" role="alert">
          {props.edit.because}
        </p>
      )}
      <SiteChip {...props} />
      <Routes record={props.record} work={props.work} />
      <NextUp work={props.work} />
      <HeadFacts {...props} offers={offers} />
    </>
  );
}

/** Back to the book, beside the client's name. */
export function BackRow(props: {
  readonly name: string | null;
  readonly onBack: () => void;
}): ReactElement {
  return (
    <div className="clcard__back">
      <button
        className="clcard__backbtn"
        type="button"
        aria-label="All clients"
        title="All clients"
        onClick={props.onBack}
      >
        <Icon name="angle-small-left" size="sm" />
      </button>
      {props.name === null ? null : <span className="clcard__backt">{props.name}</span>}
    </div>
  );
}
