// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useState, type ReactElement } from 'react';
import type { OperationsClient } from '../../operations/client.ts';
import { isLead, leadAge, LeadRows } from './lead-rows.tsx';
import { EMPTY_LEAD_FACETS, LeadFilters, leadReading, type LeadFacets } from './lead-filters.tsx';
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
function leadMatches(row: LeadRow, value: LeadFacets, now: number): boolean {
  const asked = value.query.trim().toLowerCase();
  return (
    isLead(row.lifecycle) &&
    (!value.week || leadAge(row.createdAt, now) < 7) &&
    (!value.sitting || leadAge(row.createdAt, now) >= 14) &&
    [row.name, row.mainContact, row.industry, row.lifecycle].some((text) =>
      text?.toLowerCase().includes(asked),
    )
  );
}
function useLeadClock(): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => {
      setNow(Date.now());
    }, 60_000);
    return () => {
      window.clearInterval(timer);
    };
  }, []);
  return now;
}
function LeadsOf(props: LeadsProps): ReactElement {
  const [value, change] = useState(EMPTY_LEAD_FACETS);
  const now = useLeadClock();
  const reading = leadReading(value);
  const filtered = reading !== '';
  const rows = props.rows.filter((row) => leadMatches(row, value, now));
  return (
    <section className="leads" aria-label="Leads">
      <LeadFilters
        value={value}
        change={change}
        filtered={filtered}
        client={props.client}
        onCreated={props.onCreated}
      />
      {filtered ? <p className="leads__reading">Reading this as {reading}</p> : null}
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
