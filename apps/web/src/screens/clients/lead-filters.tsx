// SPDX-License-Identifier: AGPL-3.0-only
import type { ReactElement } from 'react';
import { Icon } from '@launchastro/ui';
import type { OperationsClient } from '../../operations/client.ts';
import { NewLead } from './NewLead.tsx';

export interface LeadFacets {
  readonly query: string;
  readonly week: boolean;
  readonly stage: boolean;
  readonly sitting: boolean;
}
export const EMPTY_LEAD_FACETS: LeadFacets = {
  query: '',
  week: false,
  stage: false,
  sitting: false,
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
    value.stage ? 'stage Lead' : null,
    value.sitting ? 'sitting 14+ days' : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

export function LeadFilters(props: {
  readonly value: LeadFacets;
  readonly change: (value: LeadFacets) => void;
  readonly filtered: boolean;
  readonly client: OperationsClient;
  readonly onCreated: (clientId: string) => void;
}): ReactElement {
  const { value, change } = props;
  return (
    <div className="leads__filters">
      <LeadSearch
        value={value.query}
        change={(query) => {
          change({ ...value, query });
        }}
      />
      <span className="leads__filter-label">Filter</span>
      <button
        className="btn btn--primary btn--sm leads__clear"
        type="button"
        data-lead-clear
        disabled={!props.filtered}
        onClick={() => {
          change(EMPTY_LEAD_FACETS);
        }}
      >
        Clear all
      </button>
      {facets.map(([key, label]) => (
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
      ))}
      <div className="leads__action">
        <NewLead client={props.client} onCreated={props.onCreated} />
      </div>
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
