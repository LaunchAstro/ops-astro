// SPDX-License-Identifier: AGPL-3.0-only
//
// Leads by where they came from (#3344): one choice each of the sources and the ad campaigns the
// leads in the book have, so nobody is offered one that finds nothing. A book without either
// draws no box. A campaign's name is a stranger's text and is drawn as text.

import type { ReactElement } from 'react';
import type { LeadRow } from './lead-rows.tsx';

/** What each box asks for; empty is every lead. */
export interface LeadOrigin {
  readonly source: string;
  readonly campaign: string;
}
type Kind = keyof LeadOrigin;

const BOXES: readonly (readonly [kind: Kind, name: string, every: string])[] = [
  ['source', 'Source', 'Any source'],
  ['campaign', 'Campaign', 'Any campaign'],
];

const same = (one: string): string => one.trim().toLowerCase();

/** Each value the rows hold once, whatever its letter case; the one chosen stays offered. */
export function originsOf(rows: readonly LeadRow[], kind: Kind, chosen: string): readonly string[] {
  const held = [chosen, ...rows.map((row) => row[kind] ?? '')].filter((value) => value !== '');
  // The first of a spelling is kept, so what was chosen is offered as it was chosen.
  const once = new Map(held.toReversed().map((value) => [same(value), value]));
  return [...once.values()].toSorted((a, b) => a.localeCompare(b));
}

export const fromOrigin = (row: LeadRow, asked: LeadOrigin): boolean =>
  BOXES.every(([kind]) => asked[kind] === '' || same(row[kind] ?? '') === same(asked[kind]));

export function LeadOrigins(props: {
  readonly rows: readonly LeadRow[];
  readonly value: LeadOrigin;
  readonly change: (value: LeadOrigin) => void;
}): ReactElement {
  return (
    <>
      {BOXES.map(([kind, name, every]) => {
        const offered = originsOf(props.rows, kind, props.value[kind]);
        if (offered.length === 0) return null;
        return (
          <select
            key={kind}
            className="leads__facet"
            aria-label={name}
            data-lead-origin={kind}
            value={props.value[kind]}
            onChange={(event) => {
              props.change({ ...props.value, [kind]: event.target.value });
            }}
          >
            <option value="">{every}</option>
            {offered.map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>
        );
      })}
    </>
  );
}
