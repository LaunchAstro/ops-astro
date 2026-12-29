// SPDX-License-Identifier: AGPL-3.0-only
//
// The column grants (AW-02: planned_runs moves its state alone) held against
// the contract, and an actual update of each granted column by every caller.
// Beside `restricted-calls-callers.ts`, whose callers it drives.

import type { AdminConnection } from '../../packages/core-records/src/tenancy/database.ts';
import { APPLICATION_ROLE } from '../support/fresh-database.ts';
import { describeOutcome } from './restricted-calls-cases.ts';
import {
  catalogueColumnGrants,
  columnUpdatesAt,
  reached,
  roleColumnGrantsAt,
} from './restricted-calls-catalogue.ts';
import {
  APPLICATION_CALLERS,
  fingerprint,
  type CallerName,
  type Callers,
} from './restricted-calls-callers.ts';

/**
 * The column grants held against the contract, then an actual update of each
 * granted column by every caller: the own business moves its own rows, every
 * other application position touches none, and every other role is refused.
 * Returns what is wrong, one line each; an empty list is the contract met.
 */
export async function columnUpdateFindings(
  admin: AdminConnection,
  callers: Callers,
  active: readonly CallerName[],
  business: string,
  at?: string,
): Promise<string[]> {
  const pairs = columnUpdatesAt(at);
  const held = await catalogueColumnGrants(admin);
  const wanted = [
    ...pairs.map((pair) => `${APPLICATION_ROLE} UPDATE ${pair}`),
    ...roleColumnGrantsAt(at),
  ].toSorted();
  const wrong = held.join(', ') === wanted.join(', ') ? [] : [`column grants: ${held.join(', ')}`];
  for (const pair of pairs) {
    // One table at a time: the callers share their connections.
    // oxlint-disable-next-line no-await-in-loop
    wrong.push(...(await columnCalls(admin, callers, active, business, pair, at)));
  }
  return wrong;
}

/**
 * Tables whose BEFORE UPDATE trigger refuses the own business's no-op update,
 * past privilege and tenancy. 20261006080000 (MP-14-10a): a standing mandate is
 * written once, so an update that does not move its revision by one is refused
 * as a constraint (23001, restrict_violation). 20261114112200: an activation's
 * change moves its revision one step, so the same (23514). 20261013051839 (C80):
 * a page of a client's site is unbound and bound again, never changed, so every
 * update raises. 20261028142500 (C35): a capture only moves forward, so a
 * requested or landed capture left as it was raises. Each counts from its
 * migration.
 */
const OWN_UPDATE_REFUSALS: Readonly<Record<string, { from: string; outcome: string }>> = {
  'public.activations': { from: '20261114112200', outcome: 'constraint' },
  'public.standing_mandates': { from: '20261006080000', outcome: 'constraint' },
  'public.party_site_pages': { from: '20261013051839', outcome: 'raised' },
  'public.review_captures': { from: '20261028142500', outcome: 'raised' },
};

/**
 * Tables that belong to the installation and no business, so every application position meets their
 * rows and everybody else is still refused. #4004: the file scanner's one row.
 */
const OF_THE_INSTALLATION: ReadonlySet<string> = new Set(['ops.file_scanner']);

/** A column update's answer: the own business its own rows, other application positions none. */
function columnExpected(caller: CallerName, own: string, table: string, at?: string): string {
  if (!APPLICATION_CALLERS.has(caller)) return 'denied';
  if (OF_THE_INSTALLATION.has(table)) return own;
  if (caller !== 'login in the wrapper, own tenant') return 'rows 0';
  const refusal = OWN_UPDATE_REFUSALS[table];
  return refusal !== undefined && (at === undefined || reached(at, refusal.from))
    ? refusal.outcome
    : own;
}

async function columnCalls(
  admin: AdminConnection,
  callers: Callers,
  active: readonly CallerName[],
  business: string,
  pair: string,
  at?: string,
): Promise<string[]> {
  const table = pair.slice(0, pair.lastIndexOf('.'));
  const column = pair.slice(pair.lastIndexOf('.') + 1);
  const scoped = !OF_THE_INSTALLATION.has(table);
  const rows = scoped ? 'where business_id = $1' : '';
  const parameters = scoped ? [business] : [];
  const text = `update ${table} set "${column}" = "${column}" ${rows} returning 1`;
  const [ownCount] = await admin.execute<{ n: number }>(
    `select count(*)::int as n from ${table} ${rows}`,
    parameters,
  );
  const own = `rows ${String(ownCount?.n ?? 0)}`;
  const wrong: string[] = [];
  // One checksum before the first call and one after each, which is the next call's before.
  let before = await fingerprint(admin, table);
  for (const caller of active) {
    // One statement at a time, each read against the state the last one left.
    // oxlint-disable-next-line no-await-in-loop
    const outcome = describeOutcome(await callers.call(caller, text, parameters));
    // oxlint-disable-next-line no-await-in-loop
    const after = await fingerprint(admin, table);
    const expected = columnExpected(caller, own, table, at);
    const line = `${pair} update ${caller}: ${outcome}`;
    if (outcome !== expected) wrong.push(`${line}, expected ${expected}`);
    if (before !== after) wrong.push(`${line}, the table changed`);
    before = after;
  }
  return wrong;
}
