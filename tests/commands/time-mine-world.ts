// SPDX-License-Identifier: AGPL-3.0-only
//
// The helpers `time-mine-read` reads its cases with (#2535): a week of its own
// in 2020 for each case, `time.mine` asked as a member, and entries placed at a
// chosen start, logged through `time.log` or, for a person outside the
// business who holds no `time:write`, written as rows.

import { randomUUID } from 'node:crypto';
import type { Member } from './fixture.ts';
import { executeRead } from '../../packages/core-commands/src/reads/execute.ts';
import { isCommandRefusal } from '../../packages/core-commands/src/commands/refusal.ts';
import type { BusinessId } from '../../packages/core-records/src/index.ts';
import type { MyTimeEntry, TimeMineResult } from '../../packages/core-wire/src/index.ts';
import { entryIdOf, type TimeWorld } from './time-world.ts';

export const HOUR = 3_600_000;

export interface Span {
  readonly since: Date;
  readonly until: Date;
}

/** The `n`th Monday from 6 January 2020, UTC, to the next. */
export function week(n: number): Span {
  const since = new Date(Date.UTC(2020, 0, 6 + 7 * n));
  return { since, until: new Date(since.getTime() + 7 * 24 * HOUR) };
}

/** `hours` after the span's start. */
export const into = (span: Span, hours: number): Date =>
  new Date(span.since.getTime() + hours * HOUR);

export const entriesOf = (answer: unknown): readonly MyTimeEntry[] => {
  if (isCommandRefusal(answer as never)) throw new Error('time.mine refused');
  return (answer as TimeMineResult).entries;
};

export const idsOf = (answer: unknown): readonly string[] =>
  entriesOf(answer).map((entry) => entry.id);

/** `time.mine` over `span`, and its answer as sent. */
export async function mine(
  w: TimeWorld,
  business: BusinessId,
  member: Member,
  span: Span,
): Promise<{ readonly answer: unknown; readonly body: string }> {
  const answer = await executeRead(w.db.app, business, member.presented, {
    read: 'time.mine',
    since: span.since.toISOString(),
    until: span.until.toISOString(),
  } as never);
  return { answer, body: JSON.stringify(answer) };
}

/** Moves an entry to start at `at`, a finished one keeping its minutes. */
export async function place(w: TimeWorld, entryId: string, at: Date): Promise<void> {
  await w.db.admin.execute(
    `update public.time_entries
          set started_at = $2::timestamptz,
              ended_at = case when ended_at is null then null
                              else $2::timestamptz + make_interval(mins => minutes) end
        where id = $1`,
    [entryId, at.toISOString()],
  );
}

/** `member` logs `duration` on `taskId`, and the entry is placed at `at`. */
export async function logAt(
  w: TimeWorld,
  business: BusinessId,
  member: Member,
  taskId: string,
  at: Date,
  logged: { readonly duration?: string; readonly note?: string } = {},
): Promise<string> {
  const { duration = '30m', note = '' } = logged;
  const answer = await w.as(business, member, {
    command: 'time.log',
    taskId,
    duration,
    note,
  });
  const entryId = entryIdOf(answer);
  await place(w, entryId, at);
  return entryId;
}

/** A finished quarter hour of `member`'s on `taskId` at `at`, written as a row. */
export async function rowAt(
  w: TimeWorld,
  business: BusinessId,
  member: Member,
  taskId: string,
  at: Date,
): Promise<string> {
  const id = randomUUID();
  await w.db.admin.execute(
    `insert into public.time_entries
         (business_id, id, task_id, person_id, actor_id, started_at, ended_at, minutes, note,
          ad_hoc, source)
       values ($1, $2, $3, $4, $5, $6::timestamptz, $6::timestamptz + interval '15 minutes',
               15, '', false, 'log')`,
    [business, id, taskId, member.personId, member.actorId, at.toISOString()],
  );
  return id;
}
