// SPDX-License-Identifier: AGPL-3.0-only
//
// Search: the one scoped query service over the lexical index (ticket C1).
//
// **Scope before candidates.** The viewer's live `read` scopes are a predicate
// of the statement that finds candidates, never a filter over what it found.
// A post-filter reads the other client's row into this process and throws it
// away, which is reading it; and a count taken before the filter is the leak
// SP-8 names. So the grants are asked first (`heldScopes`, the grant model's
// own expression of "live") to admit the viewer, and the statement judges
// each row by the same live grants inside itself (`readableTaskCondition`):
// the whole business, the named records, or, for the team only, a named map's
// tickets. A map's tickets never reach a client surface (WF-1), as `task.read`
// refuses them to a reader outside the team.
//
// `search_tsv` is kept by the record store's trigger from searchable slotted
// text (`migrations/0005_record_store.sql`), which for a task is its title.
// The ledger, the Docs panel and C84's erasure canary call this function
// rather than a second query over the same index.

import {
  heldScopes,
  readableTaskCondition,
  readableTaskParams,
  subjectsOf,
} from '../../../core-records/src/index.ts';
import type { Session, TenantQuery } from '../../../core-records/src/index.ts';
import { refuseCommand, type CommandRefusal } from '../commands/refusal.ts';
import { isInternalReader } from './tasks.ts';
import type { SearchHit, TaskSearchResult } from '../../../core-wire/src/index.ts';

/** The most hits one search answers; the ⌘K list shows a handful. */
const HIT_LIMIT = 20;
/**
 * The most a server caller may ask for; the ledger's search (MP-8-4) asks for
 * all of it. The `task.search` read passes no limit, so it stays at twenty.
 */
export const SERVER_HIT_LIMIT = 500;
/** The words of a query that reach the index; the rest are dropped. */
const WORD_LIMIT = 8;

/** A word: letters and digits only. */
const WORD = /[\p{L}\p{N}]+/gu;

/** The words of a query. */
export function wordsOf(query: string): readonly string[] {
  return (query.match(WORD) ?? []).slice(0, WORD_LIMIT);
}

/** Every one of `words`, each as a prefix. */
const all = (words: readonly string[]): string => words.map((word) => `${word}:*`).join(' & ');

/** Words joined by the signs a web address, an email address or a decimal holds. */
const PIECE = /[\p{L}\p{N}]+(?:[-._~:/?#@&=+%]+[\p{L}\p{N}]+)*/gu;

/**
 * The query `to_tsquery` is given: every word as a prefix, all of them asked.
 *
 * The index keeps `example.com` and `1.5` as one word each, so a piece written
 * with such signs may match whole instead of by its words. Whole, it is one
 * quoted operand, which Postgres splits as it split the title. `PIECE` holds no
 * quote and no backslash, the two characters that could end the operand, so the
 * operators in the answer are only the ones written here.
 *
 * The words alone stay an answer of their own: Postgres drops words such as
 * `to` and `do`, and `to-do list` must still find "To do list".
 */
export function tsqueryOf(query: string): string {
  const byWord = all(wordsOf(query));
  const asked: string[] = [];
  let left = WORD_LIMIT;
  for (const [piece] of query.matchAll(PIECE)) {
    const words = [...piece.matchAll(WORD)].slice(0, left);
    const last = words.at(-1);
    if (last === undefined) break;
    left -= words.length;
    const byWords = all(words.map(([word]) => word));
    // Cut after its last word within the limit; as a beginning it still matches.
    const whole = piece.slice(0, last.index + last[0].length);
    asked.push(last[0] === piece ? byWords : `('${whole}':* | (${byWords}))`);
  }
  const byPiece = asked.join(' & ');
  return byPiece === byWord ? byWord : `(${byWord}) | (${byPiece})`;
}

interface HitRow {
  readonly id: string;
  readonly key: string | null;
  readonly title: string | null;
}

/**
 * The tasks matching every word of `query` (`tsqueryOf`), among the tasks the
 * viewer may read. A viewer who may read none is refused, never answered with
 * an empty list; an empty list means nothing in scope matched.
 *
 * A session with no membership is refused too: the portal has no search until
 * a client search is designed (ticket C1), and a searchable field the share
 * does not show would otherwise be found by a word it never displays.
 *
 * A server caller may pass `limit` (1 to 500), checked before anything is
 * read. The answer then says whether more of the caller's own matches lie
 * past it: one row more is asked of the same scoped statement, so `more`
 * counts nothing the caller may not read.
 */
export async function searchTasks(
  tx: TenantQuery,
  session: Session,
  target: { readonly taskTypeId: string; readonly query: string; readonly limit?: number },
): Promise<TaskSearchResult | CommandRefusal> {
  const asked = target.limit === undefined ? HIT_LIMIT : target.limit;
  if (!Number.isInteger(asked) || asked < 1 || asked > SERVER_HIT_LIMIT) return LIMIT_INVALID;
  if (session.roleKey === null) return NOT_A_MEMBER;
  const wanted = target.limit === undefined ? asked : asked + 1;
  const subjects = subjectsOf(session);
  const scopes = await heldScopes(tx, subjects, { collection: 'task', action: 'read' });
  if (scopes.length === 0) return NO_READ_GRANT;

  // Key `txt_1` and title `txt_4`, the slots `reads/tasks.ts` reads.
  const rows = await tx.query<HitRow>(
    `select r.id, r.txt_1 as key, r.txt_4 as title
       from public.records r
      where r.business_id = $1
        and r.record_type_id = $2
        and r.deleted_at is null
        and ${readableTaskCondition('r', 3, isInternalReader(session.roleKey))}
        and r.search_tsv @@ to_tsquery('english', $5)
      order by ts_rank(r.search_tsv, to_tsquery('english', $5)) desc, r.txt_1
      limit $6::int`,
    [
      tx.businessId,
      target.taskTypeId,
      ...readableTaskParams(subjects),
      tsqueryOf(target.query),
      wanted,
    ],
  );
  const hits = rows.slice(0, asked).map((row) => hitOf(row));
  return target.limit === undefined
    ? { ok: true, hits }
    : { ok: true, hits, more: rows.length > asked };
}

function hitOf(row: HitRow): SearchHit {
  return { id: row.id, key: row.key ?? '', title: row.title };
}

const NO_READ_GRANT = refuseCommand(
  'SCOPE_NOT_GRANTED',
  [],
  ['no live grant covers it', 'ask a holder who may delegate'],
);

const LIMIT_INVALID = refuseCommand(
  'FIELD_VALUE_INVALID',
  ['limit'],
  [`send limit as a whole number from 1 to ${String(SERVER_HIT_LIMIT)}`],
);

const NOT_A_MEMBER = refuseCommand(
  'SCOPE_NOT_GRANTED',
  [],
  ['search is for members of the business', 'open the shared task from its link'],
);
