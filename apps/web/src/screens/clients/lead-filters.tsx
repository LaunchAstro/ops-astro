// SPDX-License-Identifier: AGPL-3.0-only
import type { ReactElement } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from '@launchastro/ui';
import type { OperationsClient } from '../../operations/client.ts';
import type { LeadRow } from './lead-rows.tsx';
import { LeadOrigins, type LeadOrigin } from './lead-source.tsx';
import { NewLead, useNewLead } from './NewLead.tsx';

export interface LeadFacets extends LeadOrigin {
  readonly query: string;
  readonly week: boolean;
  readonly sitting: boolean;
}
export const EMPTY_LEAD_FACETS: LeadFacets = {
  query: '',
  week: false,
  sitting: false,
  source: '',
  campaign: '',
};
const facets = [
  ['week', 'In the last week'],
  ['stage', 'Lead'],
  ['sitting', 'Sitting 14+ days'],
] as const;

export function leadReading(value: LeadFacets): string {
  return [
    value.query.trim() === '' ? null : `“${value.query.trim()}”`,
    value.week ? 'in the last week' : null,
    value.sitting ? 'sitting 14+ days' : null,
    value.source === '' ? null : `from ${value.source}`,
    value.campaign === '' ? null : `campaign ${value.campaign}`,
  ]
    .filter(Boolean)
    .join(' · ');
}

function LeadStage(): ReactElement {
  return (
    <button
      className="leads__facet"
      type="button"
      data-lead-facet="stage"
      aria-pressed="true"
      disabled
      title="All rows here have lifecycle Lead"
    >
      Lead
    </button>
  );
}

function LeadFacetButtons(props: {
  readonly value: LeadFacets;
  readonly change: (value: LeadFacets) => void;
}): ReactElement {
  const { value, change } = props;
  return (
    <>
      {facets.map(([key, label]) =>
        key === 'stage' ? (
          <LeadStage key={key} />
        ) : (
          <button
            key={key}
            className="leads__facet"
            type="button"
            data-lead-facet={key}
            aria-pressed={value[key]}
            onClick={() => {
              change({ ...value, [key]: !value[key] });
            }}
          >
            {label}
          </button>
        ),
      )}
    </>
  );
}

function ClearAll(props: { readonly filtered: boolean; readonly onClear: () => void }) {
  return (
    <button
      className="btn btn--primary btn--sm leads__clear"
      type="button"
      data-lead-clear
      disabled={!props.filtered}
      onClick={props.onClear}
    >
      Clear all
    </button>
  );
}

function LeadChoices(props: {
  readonly rows: readonly LeadRow[];
  readonly value: LeadFacets;
  readonly change: (value: LeadFacets) => void;
  readonly filtered: boolean;
}): ReactElement {
  const { value, change } = props;
  return (
    <>
      <ClearAll
        filtered={props.filtered}
        onClear={() => {
          change(EMPTY_LEAD_FACETS);
        }}
      />
      <LeadFacetButtons value={value} change={change} />
      <LeadOrigins
        rows={props.rows}
        value={value}
        change={(origin) => {
          change({ ...value, ...origin });
        }}
      />
    </>
  );
}

export function LeadFilters(props: {
  /** The leads themselves, before any filter: what the source and campaign boxes offer. */
  readonly rows: readonly LeadRow[];
  readonly value: LeadFacets;
  readonly change: (value: LeadFacets) => void;
  readonly filtered: boolean;
  readonly client: OperationsClient;
  readonly onCreated: (clientId: string) => void;
  /** The page's title row; null while Leads is not showing there. */
  readonly toolbar: HTMLElement | null;
  /** No title row: the search and New lead stay in this row. */
  readonly inline: boolean;
}): ReactElement {
  const { value, change } = props;
  const lead = useNewLead(props.client);
  const search = (
    <LeadSearch
      value={value.query}
      change={(query) => {
        change({ ...value, query });
      }}
    />
  );
  const action = (
    <div className="leads__action">
      <NewLead lead={lead} onCreated={props.onCreated} />
    </div>
  );
  return (
    <div className="leads__filters">
      {props.inline ? search : null}
      <span className="leads__filter-label">Filter</span>
      <LeadChoices rows={props.rows} value={value} change={change} filtered={props.filtered} />
      {props.inline ? action : null}
      {props.inline || props.toolbar === null
        ? null
        : createPortal(
            <>
              {search}
              {action}
            </>,
            props.toolbar,
          )}
    </div>
  );
}

function LeadSearch({
  value,
  change,
}: {
  readonly value: string;
  readonly change: (query: string) => void;
}): ReactElement {
  return (
    <label className="leads__search">
      <Icon name="search" size="sm" />
      <input
        type="search"
        aria-label="Search leads"
        placeholder="Search leads, or type a filter…"
        value={value}
        onChange={(event) => {
          change(event.target.value);
        }}
      />
    </label>
  );
}
