// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useState, type ReactElement } from 'react';
import { isLead } from './board-model.tsx';
import { leadAge, LeadRows, type LeadRow } from './lead-rows.tsx';
import { fromOrigin } from './lead-source.tsx';
import type { HeldLead } from './NewLead.tsx';
import { EMPTY_LEAD_FACETS, LeadFilters, leadReading, type LeadFacets } from './lead-filters.tsx';

export type { LeadRow } from './lead-rows.tsx';
export interface LeadsProps {
  readonly rows: readonly LeadRow[];
  /** The new lead being typed, held above the read these rows came from. */
  readonly lead: HeldLead;
  readonly grantKey: string;
  readonly onOpen: (clientId: string) => void;
  readonly onCreated: (clientId: string) => void;
  /** The page's title row, where the search and New lead go while Leads shows. */
  readonly toolbar?: HTMLElement | null;
  /** No title row to draw into: the search and New lead stay in the filter row. */
  readonly inline?: boolean;
}
export function Leads(props: LeadsProps): ReactElement {
  return <LeadsOf key={props.grantKey} {...props} />;
}
function leadMatches(row: LeadRow, value: LeadFacets, now: number): boolean {
  const asked = value.query.trim().toLowerCase();
  return (
    fromOrigin(row, value) &&
    (!value.week || leadAge(row.createdAt, now) < 7) &&
    (!value.sitting || leadAge(row.createdAt, now) >= 14) &&
    [row.name, row.mainContact, row.industry, row.lifecycle, row.source, row.campaign].some(
      (text) => text?.toLowerCase().includes(asked),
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
  const leads = props.rows.filter(isLead);
  const rows = leads.filter((row) => leadMatches(row, value, now));
  return (
    <section className="leads" aria-label="Leads">
      <LeadFilters
        rows={leads}
        value={value}
        change={change}
        filtered={filtered}
        lead={props.lead}
        onCreated={props.onCreated}
        toolbar={props.toolbar ?? null}
        inline={props.inline ?? true}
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
