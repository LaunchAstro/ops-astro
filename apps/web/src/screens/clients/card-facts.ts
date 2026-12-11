// SPDX-License-Identifier: AGPL-3.0-only
//
// Where each of a client's facts sits on its card (DOCK.md section 3,
// CR-01 to CR-15), and how the card's own lines read. Industry and the
// package make the line under the name, the website its chip, and Type,
// Package (with the monthly value), Services and Client since the four facts
// up front. Every other field the client type has, a field the business adds
// included, sits under More details, in the layout's order (RC-1, RC-21).

import type {
  ClientRecordView,
  RecordFieldView,
  TodoView,
} from '../../../../../packages/core-wire/src/index.ts';

/** The fields the card draws in a place of their own, never under More details. */
export const PLACED = new Set([
  'industry',
  'website',
  'client_type',
  'package',
  'monthly_value',
  'client_since',
]);

/** The record's field by key, or undefined when the client type has none. */
export const fieldOf = (record: ClientRecordView, key: string): RecordFieldView | undefined =>
  record.fields.find((field) => field.key === key);

const textOf = (field: RecordFieldView | undefined): string | null =>
  typeof field?.value === 'string' && field.value.trim() !== '' ? field.value.trim() : null;

/** Up to two initials, as the book's tile draws them. */
export const initials = (name: string): string =>
  name
    .replaceAll('&', ' ')
    .split(/\s+/u)
    .filter((word) => word !== '')
    .slice(0, 2)
    .map((word) => word.slice(0, 1).toUpperCase())
    .join('');

/** "Dental · Scale": the industry and the package that are set, or null for neither. */
export function industryLine(record: ClientRecordView): string | null {
  const parts = [textOf(fieldOf(record, 'industry')), textOf(fieldOf(record, 'package'))].filter(
    (part): part is string => part !== null,
  );
  return parts.length === 0 ? null : parts.join(' · ');
}

const WHOLE = new Intl.NumberFormat('en-AU', {
  style: 'currency',
  currency: 'AUD',
  maximumFractionDigits: 0,
});
const CENTS = new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'AUD' });

/** "Scale — $2,700/mo": the package and the monthly value that are set, or null for neither. */
export function packageLine(record: ClientRecordView): string | null {
  const name = textOf(fieldOf(record, 'package'));
  const value = fieldOf(record, 'monthly_value')?.value;
  const monthly =
    typeof value === 'number' && Number.isFinite(value)
      ? `${(Number.isInteger(value) ? WHOLE : CENTS).format(value)}/mo`
      : null;
  if (name === null) return monthly;
  return monthly === null ? name : `${name} — ${monthly}`;
}

const MONTH = new Intl.DateTimeFormat('en-AU', {
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
});

/** "March 2025": a stored day as the month it falls in, or the text as stored. */
export function monthOf(value: unknown): string | null {
  if (typeof value !== 'string' || value === '') return null;
  const day = new Date(`${value.slice(0, 10)}T00:00:00Z`);
  return Number.isNaN(day.getTime()) ? value : MONTH.format(day);
}

/** The website's chip: the address without its scheme or a closing slash, and where it goes. */
export function siteOf(record: ClientRecordView): { label: string; href: string } | null {
  const href = textOf(fieldOf(record, 'website'));
  // Only a web address the server checked as http or https is a link.
  if (href === null || !/^https?:\/\//iu.test(href)) return null;
  return { label: href.replace(/^https?:\/\//iu, '').replace(/\/$/u, ''), href };
}

/** The facts under More details: every field without a place of its own, in the layout's order. */
export const moreOf = (record: ClientRecordView): readonly RecordFieldView[] =>
  record.fields.filter((field) => !PLACED.has(field.key));

const DAY = new Intl.DateTimeFormat('en-AU', {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
});

/** The open task due soonest, overdue included, or null when none has a due day. */
export function nextUp(todos: readonly TodoView[]): TodoView | null {
  const dated = todos.filter((todo) => todo.due !== null);
  return dated.toSorted((a, b) => (a.due ?? '').localeCompare(b.due ?? ''))[0] ?? null;
}

/** "Thu 30 Jul": the day as the mockup writes it, with no comma after the weekday. */
function dayOf(day: Date): string {
  const part = (type: Intl.DateTimeFormatPartTypes): string =>
    DAY.formatToParts(day).find((each) => each.type === type)?.value ?? '';
  return `${part('weekday')} ${part('day')} ${part('month')}`;
}

/** "Send the July report — Thu 30 Jul": the task's title and its due day. */
export function nextLine(todo: TodoView): string {
  const title = todo.title ?? todo.key;
  const day = new Date(`${(todo.due ?? '').slice(0, 10)}T00:00:00Z`);
  return Number.isNaN(day.getTime()) ? title : `${title} — ${dayOf(day)}`;
}

/** The distinct industries the book's clients have, A to Z, ignoring case and spaces. */
export function industriesOf(clients: readonly { readonly industry?: unknown }[]): string[] {
  const seen = new Map<string, string>();
  for (const { industry } of clients) {
    if (typeof industry !== 'string' || industry.trim() === '') continue;
    const named = industry.trim();
    const key = named.toLowerCase();
    if (!seen.has(key)) seen.set(key, named);
  }
  return [...seen.values()].toSorted((a, b) => a.localeCompare(b));
}
