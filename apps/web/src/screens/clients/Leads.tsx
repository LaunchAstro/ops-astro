// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useState, type ReactElement } from 'react';
import { Icon } from '@launchastro/ui';
import type { OperationsClient } from '../../operations/client.ts';
import { isLead, leadAge, LeadRows } from './lead-rows.tsx';
import { NewLead } from './NewLead.tsx';
import './leads.css';

export interface LeadRow {
  readonly clientId: string;
  readonly name: string;
  readonly industry: string | null;
  readonly lifecycle: string | null;
  readonly mainContact: string | null;
  readonly createdAt: string;
}

export interface LeadsProps {
  readonly rows: readonly LeadRow[];
  readonly client: OperationsClient;
  readonly grantKey: string;
  readonly onOpen: (clientId: string) => void;
  readonly onCreated: (clientId: string) => void;
}

export function Leads(props: LeadsProps): ReactElement {
  return <LeadsOf key={props.grantKey} {...props} />;
}

function LeadsOf(props: LeadsProps): ReactElement {
  const [query, setQuery] = useState('');
  const [week, setWeek] = useState(false);
  const [stage, setStage] = useState(false);
  const [sitting, setSitting] = useState(false);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => {
      setNow(Date.now());
    }, 60_000);
    return () => {
      window.clearInterval(timer);
    };
  }, []);
  const asked = query.trim().toLowerCase();
  const filtered = asked !== '' || week || stage || sitting;
  const rows = props.rows
    .filter((row) => isLead(row.lifecycle))
    .filter((row) => !week || leadAge(row.createdAt, now) < 7)
    .filter((row) => !sitting || leadAge(row.createdAt, now) >= 14)
    .filter((row) => !stage || isLead(row.lifecycle))
    .filter((row) =>
      [row.name, row.mainContact, row.industry, row.lifecycle].some((text) =>
        text?.toLowerCase().includes(asked),
      ),
    );
  const reset = (): void => {
    setQuery('');
    setWeek(false);
    setStage(false);
    setSitting(false);
  };
  return (
    <section className="leads" aria-label="Leads">
      <div className="leads__filters">
        <label className="leads__search">
          <Icon name="search" size="sm" />
          <input
            type="search"
            aria-label="Search leads"
            placeholder="Search leads, or type a filter…"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
            }}
          />
        </label>
        <span className="leads__filter-label">Filter</span>
        <button
          className="btn btn--primary btn--sm leads__clear"
          type="button"
          data-lead-clear
          disabled={!filtered}
          onClick={reset}
        >
          Clear all
        </button>
        <button
          className="leads__facet"
          type="button"
          data-lead-facet="week"
          aria-pressed={week}
          onClick={() => {
            setWeek(!week);
          }}
        >
          In the last week
        </button>
        <button
          className="leads__facet"
          type="button"
          data-lead-facet="stage"
          aria-pressed={stage}
          onClick={() => {
            setStage(!stage);
          }}
        >
          Lead
        </button>
        <button
          className="leads__facet"
          type="button"
          data-lead-facet="sitting"
          aria-pressed={sitting}
          onClick={() => {
            setSitting(!sitting);
          }}
        >
          Sitting 14+ days
        </button>
        <div className="leads__action">
          <NewLead client={props.client} onCreated={props.onCreated} />
        </div>
      </div>
      {filtered ? (
        <p className="leads__reading">
          Reading this as{' '}
          {[
            asked === '' ? null : `“${query.trim()}”`,
            week ? 'in the last week' : null,
            stage ? 'stage Lead' : null,
            sitting ? 'sitting 14+ days' : null,
          ]
            .filter(Boolean)
            .join(' · ')}
        </p>
      ) : null}
      {rows.length === 0 ? (
        <p className="leads__empty">
          {filtered
            ? 'No lead matches that. Drop a filter to widen the book.'
            : 'There are no leads yet. Add a new lead to start the list.'}
        </p>
      ) : (
        <LeadRows rows={rows} now={now} onOpen={props.onOpen} />
      )}
    </section>
  );
}
