// SPDX-License-Identifier: AGPL-3.0-only
import type { ReactNode } from 'react';
import type { ColumnSpec, Facet } from '@launchastro/ui';
import type { ClientBoardRow } from '../../../../../packages/core-wire/src/index.ts';
import { initials } from './card-facts.ts';

export const CLIENT_COLUMNS: readonly ColumnSpec<ClientBoardRow>[] = [
  { key: 'name', label: 'Client', share: 34, min: 180, labelWidth: 90, align: 'start' },
  { key: 'contact', label: 'Contact', share: 16, min: 110, labelWidth: 90, align: 'start' },
  {
    key: 'engagement',
    label: 'Engagement',
    share: 14,
    min: 140,
    labelWidth: 110,
    align: 'start',
    sortValue: (row) => row.type,
  },
  {
    key: 'tags',
    label: 'Tags',
    share: 20,
    min: 130,
    labelWidth: 90,
    align: 'start',
    sortValue: (row) => (row.tags.length === 0 ? null : row.tags.join(', ')),
  },
  {
    key: 'monthly',
    label: 'Monthly $',
    share: 9,
    min: 100,
    labelWidth: 90,
    align: 'end',
    hideBelow: 900,
  },
  { key: 'open', label: 'Open work', share: 7, min: 90, labelWidth: 90, align: 'end' },
];

const normal = (value: string): string => value.trim().toLowerCase();
export const isLead = (row: Pick<ClientBoardRow, 'lifecycle'>): boolean =>
  row.lifecycle?.replaceAll(/\s/gu, '').toLowerCase() === 'lead';
export const clientWords = (row: ClientBoardRow): string =>
  [row.name, row.mainContact, row.industry, row.type, ...row.tags, ...row.services]
    .filter(Boolean)
    .join(' ');

/** Every facet comes from the visible book, never a separate vocabulary read. */
export function clientFacets(rows: readonly ClientBoardRow[]): readonly Facet<ClientBoardRow>[] {
  const specs: readonly [string, (row: ClientBoardRow) => readonly string[]][] = [
    ['Client', (row) => [row.name]],
    ['Tag', (row) => row.tags],
    ['Service', (row) => row.services],
    ['Engagement', (row) => (row.type === null ? [] : [row.type])],
    ['Industry', (row) => (row.industry === null ? [] : [row.industry])],
  ];
  return specs.flatMap(([kind, values]) =>
    [...new Set(rows.flatMap((row) => values(row)))].toSorted().map((label) => ({
      id: `client-board:${kind.toLowerCase()}:${encodeURIComponent(label)}`,
      kind,
      label,
      test: (row: ClientBoardRow) => values(row).some((value) => normal(value) === normal(label)),
    })),
  );
}

const dollars = new Intl.NumberFormat('en-AU', {
  style: 'currency',
  currency: 'AUD',
  maximumFractionDigits: 2,
  minimumFractionDigits: 0,
});
const chips = (names: readonly string[]) =>
  names.length === 0
    ? 'none tagged'
    : names.map((name) => (
        <span className="chip chip--soft chip--tag clientboard__chip" key={name}>
          {name}
        </span>
      ));

export function clientCell(row: ClientBoardRow, key: string): ReactNode {
  switch (key) {
    case 'name':
      return (
        <span className="clientboard__identity">
          <span className="clientboard__initials" aria-hidden="true">
            {initials(row.name)}
          </span>
          <span className="clientboard__name">{row.name}</span>
        </span>
      );
    case 'contact':
      return row.mainContact ?? 'Not set';
    case 'engagement':
      return row.type ?? 'not set';
    case 'tags':
      return <span className="clientboard__chips">{chips(row.tags)}</span>;
    case 'monthly':
      return row.monthlyValue === null ? 'Not set' : dollars.format(row.monthlyValue);
    case 'open':
      return String(row.open);
    default:
      return null;
  }
}
