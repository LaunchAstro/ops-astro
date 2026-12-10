// SPDX-License-Identifier: AGPL-3.0-only
import type { ReactElement } from 'react';
import type { ClientBoardRow } from '../../../../../packages/core-wire/src/views-client-board.ts';
export type LeadRow = Pick<
  ClientBoardRow,
  'clientId' | 'name' | 'industry' | 'lifecycle' | 'mainContact' | 'createdAt'
>;

export function leadAge(createdAt: string, now: number): number {
  return Math.max(0, Math.floor((now - Date.parse(createdAt)) / 86_400_000));
}

export function isLead(lifecycle: string | null): boolean {
  return lifecycle?.replaceAll(/\s/gu, '').toLowerCase() === 'lead';
}

const initials = (name: string): string =>
  name
    .replaceAll('&', ' ')
    .split(/\s+/u)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part.slice(0, 1).toUpperCase())
    .join('');

export function LeadRows(props: {
  readonly rows: readonly LeadRow[];
  readonly now: number;
  readonly onOpen: (clientId: string) => void;
}): ReactElement {
  return (
    <div className="leads__scroll" tabIndex={0} role="region" aria-label="Leads table">
      <table className="leads__table">
        <colgroup>
          {['34%', '19.5%', '19%', '15%', '12.5%'].map((width) => (
            <col key={width} style={{ width }} />
          ))}
        </colgroup>
        <thead>
          <tr>
            {['Lead', 'Contact', 'Industry', 'Stage', 'Age'].map((name) => (
              <th key={name} scope="col">
                <span className="leads__head">{name}</span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {props.rows.map((row) => (
            <LeadRowView key={row.clientId} row={row} now={props.now} onOpen={props.onOpen} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

function LeadRowView(props: {
  readonly row: LeadRow;
  readonly now: number;
  readonly onOpen: (clientId: string) => void;
}): ReactElement {
  const { row } = props;
  const age = leadAge(row.createdAt, props.now);
  return (
    <tr
      key={row.clientId}
      onClick={() => {
        props.onOpen(row.clientId);
      }}
    >
      <td>
        <button className="leads__identity" type="button" aria-label={`Open ${row.name}'s record`}>
          <span className="leads__initials" aria-hidden="true">
            {initials(row.name)}
          </span>
          <span className="leads__name">{row.name}</span>
        </button>
      </td>
      <td>{row.mainContact ?? 'Not set'}</td>
      <td>{row.industry ?? 'Not set'}</td>
      <td>{row.lifecycle?.trim()}</td>
      <td className="leads__age-cell">
        <span className={`leads__age${age >= 21 ? ' is-stale' : ''}`}>
          {Number.isFinite(age) ? `${String(age)}d` : 'Not available'}
        </span>
      </td>
    </tr>
  );
}
