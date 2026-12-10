// SPDX-License-Identifier: AGPL-3.0-only
//
// The client card's head (DOCK.md section 3, CR-01 to CR-15; #2933): the
// identity row (initials, name, "industry · package" and the pencil), the
// website chip, three route cards, Next up, and Type, Package, Services and
// Client since in two pairs, then More details (`card-details.tsx`).
//
// The pencil turns every fact into its box where it stands (`edit-facts.tsx`):
// Industry on the line under the name, offering the industries the book
// already has; the website in its chip; Package beside its monthly value.
// Services are changed in the Services section below, not here.
//
// Unbuilt doors are drawn and cannot be pressed, each saying in its tooltip
// what it comes with (R56): Portal comes with the full client view, Docs with
// the client's Docs folder. Tasks opens the client's work on the board, with
// its open count when the reader may read it.

import { useId, type ReactElement, type ReactNode } from 'react';
import { Icon, clientFacetId } from '@launchastro/ui';
import type {
  ClientRecordView,
  RecordFieldView,
  RecordServiceView,
  TeamMemberView,
} from '../../../../../packages/core-wire/src/index.ts';
import { pathTo } from '../../routes.ts';
import { ValueOf } from './record-values.tsx';
import { FactBox, type FactEdit } from './edit-facts.tsx';
import type { ClientWork } from './card-reads.ts';
import {
  fieldOf,
  industryLine,
  initials,
  monthOf,
  nextLine,
  packageLine,
  siteOf,
} from './card-facts.ts';

export const PORTAL_SOON = 'Coming with the full client view';
export const DOCS_SOON = 'Coming with the client’s Docs folder';

export interface CardHeadProps {
  readonly record: ClientRecordView;
  readonly services: readonly RecordServiceView[];
  readonly team: readonly TeamMemberView[];
  readonly work: ClientWork;
  readonly industries: readonly string[];
  /** The boxes while the pencil is on; null while the facts read. */
  readonly edit: FactEdit | null;
  readonly onEdit: () => void;
  readonly onCancel: () => void;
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

/** The pencil, or Save and Cancel while the boxes are open; nothing on an archived client. */
function EditControls(props: CardHeadProps): ReactElement | null {
  const { record, edit } = props;
  if (record.archived) return null;
  if (edit === null) {
    return (
      <button
        className="clcard__ic"
        type="button"
        aria-label={`Edit ${record.name}'s facts`}
        title="Edit facts"
        onClick={props.onEdit}
      >
        <Icon name="pencil" size="sm" />
      </button>
    );
  }
  return (
    <span className="clcard__acts">
      <button
        className="btn btn--text btn--sm"
        type="button"
        disabled={edit.busy}
        onClick={props.onCancel}
      >
        Cancel
      </button>
      <button className="btn btn--primary btn--sm" type="submit" disabled={edit.busy}>
        Save
      </button>
    </span>
  );
}

function Identity(props: CardHeadProps & { readonly offers: string }): ReactElement {
  const { record, edit } = props;
  const line = industryLine(record);
  return (
    <div className="clcard__id">
      <span className="clcard__av" aria-hidden="true">
        {initials(record.name)}
      </span>
      <div className="clcard__who">
        <h2 className="clcard__nm">{record.name}</h2>
        <Boxed
          field={fieldOf(record, 'industry')}
          edit={edit}
          team={props.team}
          offers={props.offers}
        >
          {line === null ? null : <p className="clcard__ind">{line}</p>}
        </Boxed>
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
      <Boxed field={fieldOf(record, 'website')} edit={edit} team={props.team}>
        {site === null ? null : (
          <a className="clcard__chip" href={site.href} target="_blank" rel="noopener noreferrer">
            <Icon name="globe" size="sm" />
            <span className="clcard__site">{site.label}</span>
            <Icon name="arrow-up-right-from-square" size="sm" />
          </a>
        )}
      </Boxed>
    </div>
  );
}

/** A route card that is not built yet: drawn, legible, and pressing it does nothing. */
function Soon(props: {
  readonly label: string;
  readonly icon: 'home' | 'document';
  readonly soon: string;
}): ReactElement {
  return (
    <button
      className="clcard__route"
      type="button"
      disabled
      title={props.soon}
      aria-label={`${props.label}: ${props.soon}`}
    >
      <Icon name={props.icon} size="sm" />
      <span className="clcard__rl">{props.label}</span>
    </button>
  );
}

function Routes(props: CardHeadProps): ReactElement {
  const { record, work } = props;
  const board = `${pathTo('agency:projects-board')}?${new URLSearchParams({ f: clientFacetId(record.name) }).toString()}`;
  return (
    <div className="clcard__go">
      <Soon label="Portal" icon="home" soon={PORTAL_SOON} />
      <a
        className="clcard__route"
        href={board}
        data-dock-open="todos"
        data-dock-place={board}
        aria-label={`Open Tasks, ${record.name}'s work`}
      >
        <Icon name="briefcase" size="sm" />
        <span className="clcard__rl">Tasks</span>
        {work.open === null ? null : (
          <span className="clcard__n" data-open-count>
            {String(work.open)}
          </span>
        )}
      </a>
      <Soon label="Docs" icon="document" soon={DOCS_SOON} />
    </div>
  );
}

/** The client's open task due soonest, from its tasks (meetings join it with the calendar). */
function NextUp(props: CardHeadProps): ReactElement | null {
  const { work } = props;
  if (!work.known) return null;
  return (
    <div className="clcard__next" data-next-up>
      <Icon name="calendar" size="sm" />
      <div className="clcard__nextw">
        <p className="clcard__nextk">Next up · from tasks</p>
        <p className="clcard__nextv">
          {work.next === null ? 'No open task has a due day.' : nextLine(work.next)}
        </p>
      </div>
      {work.next === null ? null : (
        <a
          className="btn btn--secondary btn--sm"
          href={pathTo('agency:task-detail', { key: work.next.key })}
        >
          View task
          <Icon name="arrow-small-right" size="sm" />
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

const notSet = <span className="card__sub">Not set</span>;

/** Type, Package with its monthly value, Services and Client since, in two pairs. */
function HeadFacts(props: CardHeadProps): ReactElement {
  const { record, edit, team } = props;
  const type = fieldOf(record, 'client_type');
  const since = fieldOf(record, 'client_since');
  const box = (key: string, children: ReactNode) => (
    <Boxed field={fieldOf(record, key)} edit={edit} team={team}>
      {children}
    </Boxed>
  );
  const names = props.services.map((service) => service.name).join(' · ');
  return (
    <div className="clcard__facts">
      <div className="clcard__pair">
        <Fact fieldKey="client_type" label={type?.label ?? 'Type'}>
          {box(
            'client_type',
            type === undefined ? (
              notSet
            ) : (
              <ValueOf format={type.format} value={type.value} team={team} />
            ),
          )}
        </Fact>
        <Fact fieldKey="package" label={fieldOf(record, 'package')?.label ?? 'Package'}>
          {box('package', packageLine(record) ?? notSet)}
          {edit === null ? null : box('monthly_value', null)}
        </Fact>
      </div>
      <div className="clcard__pair">
        <Fact fieldKey="services" label="Services">
          {names === '' ? notSet : names}
        </Fact>
        <Fact fieldKey="client_since" label={since?.label ?? 'Client since'}>
          {box('client_since', monthOf(since?.value) ?? notSet)}
        </Fact>
      </div>
    </div>
  );
}

/** The card's head, drawn from the record and the reads beside it. */
export function CardHead(props: CardHeadProps): ReactElement {
  const offers = useId();
  return (
    <>
      <Identity {...props} offers={offers} />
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
      <Routes {...props} />
      <NextUp {...props} />
      <HeadFacts {...props} />
    </>
  );
}
