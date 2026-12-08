// SPDX-License-Identifier: AGPL-3.0-only
//
// How a client record's field reads and how its edit box starts (#2642): one
// rule per format, the same whatever field carries it, so a field the
// business adds is drawn by its format with no code change (RC-1, RC-21).

import type { ReactElement, ReactNode } from 'react';
import type {
  RecordFieldChangeView,
  RecordFieldFormat,
  TeamMemberView,
} from '../../../../../packages/core-wire/src/index.ts';

const AUD = new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'AUD' });
const DAY = new Intl.DateTimeFormat('en-AU', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
});
const WHEN = new Intl.DateTimeFormat('en-AU', { dateStyle: 'medium', timeStyle: 'short' });

/** The team member's name, or a sentence for one who has left. */
const nameOf = (team: readonly TeamMemberView[], id: string): string =>
  team.find((person) => person.personId === id)?.name ?? 'A former team member';

/** A value as text, for the history and for any format without its own drawing. */
export function plainOf(
  format: RecordFieldFormat,
  value: unknown,
  team: readonly TeamMemberView[],
): string {
  if (value === null || value === undefined) return 'not set';
  if (format === 'money' && typeof value === 'number') return AUD.format(value);
  if (format === 'date' && typeof value === 'string') {
    const day = new Date(`${value.slice(0, 10)}T00:00:00Z`);
    return Number.isNaN(day.getTime()) ? value : DAY.format(day);
  }
  if (format === 'abn' && typeof value === 'string' && /^\d{11}$/u.test(value)) {
    return `${value.slice(0, 2)} ${value.slice(2, 5)} ${value.slice(5, 8)} ${value.slice(8)}`;
  }
  if (format === 'person' && typeof value === 'string') return nameOf(team, value);
  if (format === 'flag') return value === true ? 'Yes' : 'No';
  return typeof value === 'string' || typeof value === 'number' ? String(value) : 'set';
}

/** A field's value as it reads on the record: a link where it is one, else its text. */
export function ValueOf(props: {
  readonly format: RecordFieldFormat;
  readonly value: unknown;
  readonly team: readonly TeamMemberView[];
}): ReactElement {
  const { format, value } = props;
  if (value === null || value === undefined) return <span className="card__sub">Not set</span>;
  // Only a web address the server checked as http or https is a link.
  if (format === 'url' && typeof value === 'string' && /^https?:\/\//iu.test(value)) {
    return (
      <a href={value} target="_blank" rel="noopener noreferrer">
        {value}
      </a>
    );
  }
  if (format === 'email' && typeof value === 'string')
    return <a href={`mailto:${value}`}>{value}</a>;
  if (format === 'long_text' && typeof value === 'string') {
    const lines: ReactNode[] = [];
    for (const [at, line] of value.split('\n').entries()) {
      if (at > 0) lines.push(<br key={`br-${String(at)}`} />);
      lines.push(line);
    }
    return <span>{lines}</span>;
  }
  return <span>{plainOf(format, value, props.team)}</span>;
}

/** A field's earlier values, newest first, folded away until asked for. */
export function HistoryOf(props: {
  readonly label: string;
  readonly format: RecordFieldFormat;
  readonly history: readonly RecordFieldChangeView[];
  readonly team: readonly TeamMemberView[];
}): ReactElement | null {
  if (props.history.length === 0) return null;
  return (
    <details data-field-history>
      <summary>{`${props.label}: earlier values (${String(props.history.length)})`}</summary>
      <ul>
        {props.history.map((change) => (
          <li key={`${change.at}-${plainOf(props.format, change.to, props.team)}`}>
            {`${plainOf(props.format, change.from, props.team)} to ${plainOf(props.format, change.to, props.team)}, `}
            {`by ${change.by ?? (change.byKind === 'agent' ? 'an agent' : 'the system')}, ${WHEN.format(new Date(change.at))}`}
          </li>
        ))}
      </ul>
    </details>
  );
}

/** The text an edit box starts with: the stored value as typed, or empty. */
export function draftOf(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return '';
}
