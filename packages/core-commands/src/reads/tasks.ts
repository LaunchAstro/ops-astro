// SPDX-License-Identifier: AGPL-3.0-only
//
// Reading a task, and reading the tasks on a board.
//
// Both read the **slots**, not `data`. The slots are the projection the field
// table fixes -- state `uuid_1`, assignee `uuid_2`, title `txt_4`, due `ts_1`,
// priority `num_1`, completed_at `ts_2` -- and reading them is what makes a
// read of a task and the trigger that writes it two halves of one claim. A read
// out of `data` would still return the right answer on a record the trigger had
// stopped projecting, which is the failure worth catching.
//
// `description`, `agent_brief`, `page_link`, `estimated_minutes` and
// `category` are the exceptions and have to be: they are unslotted on purpose (`tasks/spine.ts`),
// so `data` is where they live.
//
// A task that is not here, and a task that is in another business, produce
// nothing to distinguish them: the query is scoped by the business the session
// set, so a foreign identifier simply matches no row and the caller is told
// NOT_FOUND -- the same answer, in the same shape, as an identifier that was
// never real.

import type { TaskSpine } from '../commands/context.ts';
import { extrasForTasks, movesOf, OPEN_TODO_SQL, type TodoScope } from './todo-evidence.ts';

import {
  commentSignals,
  externalCommentProjection,
  readTaskComments,
  readFieldDefinitions,
  isLive,
  isUuid,
  readTaskTime,
  tagsOfTask,
  wayfinderCondition,
  INTERNAL_ROLE_KEYS,
  EFFECTIVE_GRANTS,
  readableTaskCondition,
  readableTaskParams,
  readsWholeBusiness,
} from '../../../core-records/src/index.ts';
import type { Subject, TenantQuery } from '../../../core-records/src/index.ts';
import type { SharedTaskView, TaskDetail, TaskSummary } from './requests.ts';
import type {
  BoardTask,
  InternalCommentView,
  InternalTaskDetail,
} from '../../../core-wire/src/index.ts';

import { openEnvelopeOf } from '../../../core-runtime/src/index.ts';
import { readAlerts } from '../../../core-runtime/src/index.ts';
import { readTaskWork } from './proposals.ts';
import { taskCapCurrency } from './task-cap.ts';
import { awaitingApproval, awaitingTheReader, type DecideReach } from './awaiting.ts';
import { readRanks } from './board-rank.ts';
import { readActualMinutes } from './board-time.ts';
import { readTaskRank, type RankPool } from './rank.ts';
import { readBoardCrumb } from './board-crumb.ts';
import { readTaskSteps } from './steps.ts';
import { historyOf } from './task-history.ts';
import { actorNamesFor } from './actor-names.ts';
import { readTaskAgents } from './task-agents.ts';
import { openDeleteRequest } from './delete-request.ts';
import { NO_AGENTS, readBoardAgents } from './board-agents.ts';
import { NO_COMMENTS, readBoardComments } from './board-comments.ts';

/** A board row as read here; `task.board` adds the client the caller reaches. */
type BoardRead = Omit<BoardTask, 'client'>;

// A served row is always in its reader's pool; this is only the type's answer.
const UNRANKED = { number: null, score: null, calc: '' } as const;

export interface TaskRowRead {
  readonly id: string;
  readonly revision: string;
  /** When the task last changed; the board's freshness stamp (MP-5-7). */
  readonly updated_at: Date;
  readonly key: string | null;
  readonly title: string | null;
  readonly due: Date | null;
  readonly priority: string | null;
  readonly impact: number | null;
  readonly confidence: number | null;
  readonly ease: number | null;
  readonly completed_at: Date | null;
  readonly started_at: Date | null;
  readonly description: string | null;
  readonly agent_brief: string | null;
  readonly page_link: string | null;
  readonly estimated_minutes: string | null;
  readonly category: string | null;
  readonly state_id: string | null;
  readonly state_key: string | null;
  readonly state_label: string | null;
  readonly state_machine_category: string | null;
  readonly state_position: string | null;
  readonly assignee_id: string | null;
  readonly assignee_name: string | null;
  readonly ad_hoc: boolean | null;
  readonly board_id: string | null;
  readonly stage: string | null;
  readonly client_set: boolean;
}

/**
 * Where a served board row sits in its task tree, sent beside each `BoardTask`:
 * the parent it is drawn under, when that parent is served too, and `context`
 * on a parent served only because a subtask under it matched. Both absent for
 * a plain top-level row, so a reader that knows neither reads the row as before.
 */
interface BoardTreeFields {
  readonly parent?: string;
  readonly context?: true;
}

/** A board row: the task, its parent when the board serves its tree, and whether it is only context. */
type BoardRowRead = TaskRowRead & { readonly parent_id: string | null; readonly context: boolean };

// The task's state record, by the slot the trigger keeps (`uuid_1`). One copy
// for the member's summary and the shared view, so the two cannot disagree
// about which state a task is in.
const STATE_JOIN = `
    left join public.records s
      on s.business_id = r.business_id and s.id = r.uuid_1 and s.deleted_at is null`;

// `revision` is bigint and this driver hands a bigint back as a string, so it
// is read as text and converted once, here. `priority` is numeric, which is
// the same story for the same reason.
const selectTasks = (extra: string): string => `
  select ${extra}r.id,
         r.revision::text as revision,
         r.updated_at,
         r.txt_1 as key,
         r.txt_4 as title,
         r.ts_1  as due,
         r.num_1::text as priority,
         r.num_3::integer as impact,
         r.num_4::integer as confidence,
         r.num_5::integer as ease,
         r.ts_2  as completed_at,
         (r.data ->> 'started_at')::timestamptz as started_at,
         r.data ->> 'description' as description,
         r.data ->> 'agent_brief' as agent_brief,
         r.data ->> 'page_link' as page_link,
         r.data ->> 'estimated_minutes' as estimated_minutes,
         r.data ->> 'category' as category,
         s.id as state_id,
         s.data ->> 'key' as state_key,
         s.data ->> 'label' as state_label,
         s.data ->> 'machine_category' as state_machine_category,
         s.data ->> 'position' as state_position,
         p.id as assignee_id,
         p.display_name as assignee_name,
         r.bool_2 as ad_hoc,
         r.uuid_5 as board_id,
         r.txt_5 as stage,
         r.uuid_7 is not null as client_set
    from public.records r${STATE_JOIN}
    left join public.people p
      on p.business_id = r.business_id and p.id = r.uuid_2`;

export const SELECT: string = selectTasks('');

export function summaryOf(row: TaskRowRead): TaskSummary {
  return {
    id: row.id,
    key: row.key ?? '',
    title: row.title,
    state:
      row.state_id === null
        ? null
        : {
            id: row.state_id,
            key: row.state_key ?? '',
            label: row.state_label ?? '',
            machineCategory: row.state_machine_category ?? '',
          },
    assignee:
      row.assignee_id === null
        ? null
        : { personId: row.assignee_id, name: row.assignee_name ?? '' },
    due: row.due === null ? null : row.due.toISOString(),
    priority: row.priority === null ? null : Number(row.priority),
    completedAt: row.completed_at === null ? null : row.completed_at.toISOString(),
    startedAt: row.started_at === null ? null : row.started_at.toISOString(),
    revision: Number(row.revision),
  };
}

/**
 * The record a caller named, whether they named its identifier or its key.
 *
 * A task's address is its key -- `T-14`, the thing a person reads out and
 * types -- and `routes.ts` says so deliberately. The identifier is what the
 * record is stored under. Accepting both here is what lets the address in the
 * bar be the key while the read stays a read of one record, and it is one
 * lookup rather than a second read declaration.
 *
 * Nothing is cast that is not first matched: a value that is not a uuid is
 * never handed to Postgres as one, and a key that names nothing comes back
 * undefined, which the caller turns into the same `NOT_FOUND` a wrong business
 * gets.
 */
export async function resolveTaskId(
  tx: TenantQuery,
  taskTypeId: string,
  given: string,
): Promise<string | undefined> {
  if (isUuid(given)) return given;
  const rows = await tx.query<{ readonly id: string }>(
    `select r.id from records r
      where r.business_id = $1 and r.record_type_id = $2 and r.txt_1 = $3
        and r.deleted_at is null`,
    [tx.businessId, taskTypeId, given],
  );
  return rows[0]?.id;
}

/**
 * Which comments a caller is shown, and in what.
 *
 * The internal projection is every comment in full; the external one is
 * `externalCommentProjection`, which is an allowlist in both directions — the
 * client comments, in the fields the catalogue marks `shared`.
 *
 * **External is the default, and that is the mechanism.** A role is shown the
 * internal projection only if it is one of the roles named below; anything
 * else — a role a later release adds, a role a preset installs, a typo — is
 * shown the client view. An allowlist pointing the other way would mean a role
 * nobody classified sees everything, which is how the leak arrives with the
 * next kind of member rather than with this one.
 */
const INTERNAL_ROLES: ReadonlySet<string> = new Set(INTERNAL_ROLE_KEYS);

export function isInternalReader(roleKey: string | null): boolean {
  return roleKey !== null && INTERNAL_ROLES.has(roleKey);
}

/**
 * Who is reading the comments: an internal reader, whose own rows are marked
 * by their actor, or anyone else, who gets the shared projection.
 */
export type CommentReader =
  { readonly internal: true; readonly actorId: string } | { readonly internal: false };

async function commentsFor(
  tx: TenantQuery,
  commentTypeId: string | undefined,
  taskId: string,
  reader: CommentReader,
): Promise<readonly Readonly<Record<string, unknown>>[]> {
  // A business with no comment type has no comments, which is an empty list
  // and not a fault: the task detail is still the task detail.
  if (commentTypeId === undefined) return [];
  if (!reader.internal) {
    const fields = await readFieldDefinitions(tx, commentTypeId);
    const keys = fields
      .filter((field) => isLive(field) && field.visibilityClass === 'shared')
      .map((field) => field.key);
    return externalCommentProjection(
      await readTaskComments(tx, commentTypeId, taskId, keys),
      fields,
    );
  }
  const comments = await readTaskComments(tx, commentTypeId, taskId);
  // Each author named by the rule the history names its actors by (#2593).
  const names = await actorNamesFor(
    tx,
    comments.map((comment) => comment.authorActorId),
    reader.internal,
  );
  // The times as the ISO strings they are sent as, so the type this builds is
  // the one a client parses (`views.ts`).
  const signals = commentSignals(comments);
  return comments.map((comment): InternalCommentView => {
    const view: InternalCommentView = {
      id: comment.id,
      audience: comment.audience,
      author: comment.authorActorId,
      authorName: names.get(comment.authorActorId) ?? null,
      body: comment.body,
      comment_type: comment.commentType,
      posted_at: comment.postedAt.toISOString(),
      edited_at: comment.editedAt?.toISOString() ?? null,
      source: comment.source,
      parent: comment.parentId,
      signal: signals.get(comment.id) ?? null,
      own: comment.authorActorId === reader.actorId,
    };
    // A pin carries its spot (C35); every other comment keeps its shape.
    return comment.anchor === null ? view : Object.assign(view, { anchor: comment.anchor });
  });
}

/**
 * The proposals and the token ledger (MP-6-5), from the one statement, so an
 * envelope and its per-run rows are one snapshot. The ledger names the
 * business's cap and its limit, so only an internal reader is shown it; an
 * agent, a delegate on one task, gets null (I09).
 */
async function workOf(
  tx: TenantQuery,
  taskId: string,
  internal: boolean,
): Promise<Pick<TaskDetail, 'proposals' | 'ledger'>> {
  const work = await readTaskWork(tx, taskId);
  return { proposals: work.proposals, ledger: internal ? work.ledger : null };
}

/** The unslotted fields the task and its board row both carry, out of `data`. */
function unslottedOf(
  row: TaskRowRead,
): Pick<TaskDetail, 'pageLink' | 'estimateMinutes' | 'category'> {
  return {
    pageLink: row.page_link,
    estimateMinutes: row.estimated_minutes === null ? null : Number(row.estimated_minutes),
    category: row.category,
  };
}

/** Nullable marks from the canonical slots, admitted only on the internal read. */
function scoresOf(row: TaskRowRead): Pick<InternalTaskDetail, 'scores'> {
  return { scores: { impact: row.impact, confidence: row.confidence, ease: row.ease } };
}

/** One task with its history (and one entry of it, `historyEventId`), or nothing at all. */
export async function readTaskDetail(
  tx: TenantQuery,
  taskTypeId: string,
  recordId: string,
  comments: { readonly commentTypeId: string | undefined } & CommentReader,
  rankPool: RankPool,
  /** The person whose own time is sent (RS-VAULT-9); null sends none, as to an agent. */
  timeReader: string | null,
  historyEventId?: string,
): Promise<(TaskDetail & Pick<InternalTaskDetail, 'scores'>) | undefined> {
  // A malformed identifier is not cast and not queried: the cast would raise
  // where the contract promises a refusal, and teach the caller it is no uuid.
  if (!isUuid(recordId)) return undefined;
  const rows = await tx.query<TaskRowRead>(
    `${SELECT}
      where r.business_id = $1 and r.record_type_id = $2 and r.id = $3
        and r.deleted_at is null`,
    [tx.businessId, taskTypeId, recordId],
  );
  const row = rows[0];
  if (row === undefined) return undefined;
  return {
    ...summaryOf(row),
    description: row.description,
    agentBrief: row.agent_brief,
    ...unslottedOf(row),
    ...(comments.internal ? await teamOnly(tx, row) : {}),
    ...(await historyOf(tx, row.id, comments.internal, rankPool, historyEventId)),
    comments: await commentsFor(tx, comments.commentTypeId, row.id, comments),
    // The proposals go to every reader of the detail, internal or external,
    // because the projection carries no comment body and no field value the
    // catalogue classifies -- it carries the proposal's own payload, which is
    // what the proposer put in it and what the decision was about. An external
    // reader who may see the task may see what somebody proposed doing to it.
    ...(await workOf(tx, row.id, comments.internal)),
    capCurrency: await taskCapCurrency(tx, row.id),
    envelope: envelopeOf(await openEnvelopeOf(tx, row.id)),
    alerts: await readAlerts(tx, row.id),
    rank: await readTaskRank(tx, taskTypeId, row.id, rankPool),
    adHoc: row.ad_hoc === true,
    clientAccess: (await outsideHolders(tx, row.id)).length > 0,
    board: await readBoardCrumb(tx, taskTypeId, row.board_id, rankPool),
    stage: row.stage,
    clientSet: row.client_set,
    steps: await readTaskSteps(tx, taskTypeId, row.id, rankPool),
    time: await timeFor(tx, taskTypeId, row.id, timeReader, rankPool),
    tags: await tagsOfTask(tx, row.id),
    ...(await readTaskAgents(tx, row.id, timeReader)),
  };
}

/** What a reader inside the business alone is sent: the marks, and an open request to delete (#2351). */
async function teamOnly(tx: TenantQuery, row: TaskRowRead) {
  return { ...scoresOf(row), deleteRequest: await openDeleteRequest(tx, row.id) };
}

/** The open envelope a top-up raises (T2e), its totals as numbers. */
const envelopeOf = (open: Awaited<ReturnType<typeof openEnvelopeOf>>): TaskDetail['envelope'] =>
  open === undefined
    ? null
    : {
        ...open,
        maximumMinor: +open.maximumMinor,
        heldMinor: +open.heldMinor,
        actualMinor: +open.actualMinor,
      };

/**
 * One task as a reader outside the business sees it, or nothing at all.
 *
 * Built up from the catalogue rather than down from `readTaskDetail`: the
 * field values are read only for the definitions marked `shared`, so a field
 * nobody classified never leaves the database on this path, and the comments
 * are `externalCommentProjection`, the same allowlist the agent reader uses.
 * A slotted field is read from its slot, which is the projection the trigger
 * keeps, and an unslotted one from `data`.
 */
export async function readSharedTask(
  tx: TenantQuery,
  taskTypeId: string,
  recordId: string,
  commentTypeId: string | undefined,
): Promise<SharedTaskView | undefined> {
  if (!isUuid(recordId)) return undefined;
  const shared = (await readFieldDefinitions(tx, taskTypeId)).filter(
    (field) => isLive(field) && field.visibilityClass === 'shared',
  );
  // Only the shared slots and `data` keys are selected: a private value is
  // not fetched and then dropped, it is never fetched.
  const slots = shared.flatMap((field) =>
    field.key === 'state' || field.slot === null ? [] : [slotColumn(field.slot)],
  );
  const keys = shared.filter((field) => field.slot === null).map((field) => field.key);
  const rows = await tx.query<Readonly<Record<string, unknown>>>(
    `select r.revision::text as revision, ${slots.map((slot) => `r.${slot}, `).join('')}
            (select coalesce(jsonb_object_agg(e.key, e.value), '{}'::jsonb)
               from jsonb_each(r.data) e where e.key = any($4::text[])) as data,
            s.data ->> 'label' as shared_state_label, ${wayfinderCondition('r')} as wayfinder
       from public.records r${STATE_JOIN}
      where r.business_id = $1 and r.record_type_id = $2 and r.id = $3
        and r.deleted_at is null`,
    [tx.businessId, taskTypeId, recordId, keys],
  );
  const row = rows[0];
  if (row === undefined) return undefined;
  // A map, its tickets and their threads never reach a client surface (WF-1), even
  // under a grant written behind the share path's back; asked in the query above.
  if (row['wayfinder'] === true) return undefined;
  const data = (row['data'] ?? {}) as Readonly<Record<string, unknown>>;
  const fields: Record<string, unknown> = {};
  for (const field of shared) {
    // A shared state is its label, the word the member's read shows: the state
    // record's identifier tells a reader who cannot read state records nothing (I09).
    if (field.key === 'state') {
      fields[field.key] = row['shared_state_label'] ?? null;
      continue;
    }
    fields[field.key] = field.slot === null ? (data[field.key] ?? null) : (row[field.slot] ?? null);
  }
  return {
    id: recordId.toLowerCase(),
    // `revision` is `bigint`, which this driver hands back as a string.
    revision: Number(row['revision']),
    fields,
    comments: await commentsFor(tx, commentTypeId, recordId, { internal: false }),
  };
}

/** A slot named by the catalogue, checked before it is written into a statement. */
function slotColumn(slot: string): string {
  if (!/^(?:uuid|txt|ts|num|bool)_[0-9]+$/u.test(slot)) {
    throw new Error(`readSharedTask: ${slot} is not a slot column`);
  }
  return slot;
}

/**
 * The live tasks on one board, or the unboarded ones when the board is null,
 * that the caller's grants reach.
 *
 * Unboarded is a real answer and not a missing filter: `task.create` takes no
 * board (acceptance B1), so every task starts here and a board read that
 * quietly returned everything would make the first case untestable.
 *
 * A named board is already a live task by the time it gets here: `task.board`
 * refuses anything else, a malformed identifier included, through
 * `boardExists` before it calls this.
 *
 * `readers` are the caller's subjects, whose read reach each statement judges
 * inside itself (`readableTaskCondition`); null reads every task, for a caller
 * that has judged reach already.
 */
export async function readBoard(
  tx: TenantQuery,
  taskTypeId: string,
  board: string | null | TodoScope,
  readers: readonly Subject[] | null,
): Promise<readonly TaskSummary[]> {
  return (await readBoardStamped(tx, taskTypeId, board, readers)).tasks;
}

/** A live task the readers may read, as alias `alias`: each tree step is judged in its own row. */
const liveReadable = (alias: string): string =>
  `${alias}.business_id = $1 and ${alias}.record_type_id = $2 and ${alias}.deleted_at is null
          and ($4::text[] is null or ${readableTaskCondition(alias, 4)})`;

// Follow the board's readable paths. UNION stops cycles, and summing entries
// separately keeps multiple logs from multiplying a task's estimate.
async function timeFor(
  tx: TenantQuery,
  taskTypeId: string,
  taskId: string,
  personId: string | null,
  pool: RankPool,
): Promise<TaskDetail['time']> {
  if (personId === null || pool.kind === 'task') return null;
  const own = await readTaskTime(tx, taskId, personId);
  const rows = await tx.query<{ readonly estimate: number | null; readonly actual: number }>(
    `with recursive tree as (
       select r.id, (r.data ->> 'estimated_minutes')::numeric as estimate
         from public.records r where r.id = $3 and ${liveReadable('r')}
       union
       select c.id, (c.data ->> 'estimated_minutes')::numeric
         from public.records c join tree t on c.uuid_4 = t.id
        where ${liveReadable('c')})
     select sum(estimate)::float8 as estimate,
            (select coalesce(sum(e.minutes), 0)::float8 from public.time_entries e
              where e.business_id = $1 and e.deleted_at is null
                and e.task_id in (select id from tree)) as actual
       from tree`,
    [tx.businessId, taskTypeId, taskId, ...readableTaskParams(pool.subjects)],
  );
  return {
    ...own,
    rollup: { estimateMinutes: rows[0]?.estimate ?? null, actualMinutes: rows[0]?.actual ?? 0 },
  };
}

/** The statement `readBoardRows` runs; its parameters are listed there. */
const BOARD_ROWS = `with recursive reach as (
   select $4::text[] is null or ${readsWholeBusiness('$1', 4)} as whole_business),
 hit as (
   select r.id, r.uuid_4 as parent from public.records r${STATE_JOIN}
    where r.business_id = $1 and r.record_type_id = $2 and r.deleted_at is null
      and ($6::boolean or (($3::uuid is null and r.uuid_5 is null) or r.uuid_5 = $3::uuid))
      and ($4::text[] is null or ${readableTaskCondition('r', 4)})
      and ($7::uuid is null or r.uuid_2 = $7::uuid)
      and ($8::uuid is null or r.uuid_7 = $8::uuid)
      and (not $6::boolean or (${OPEN_TODO_SQL}))),
 up as (
   select p.id, p.uuid_4 as parent from public.records p join hit h on p.id = h.parent
    where not $6::boolean and ${liveReadable('p')}
   union
   select p.id, p.uuid_4 from public.records p join up u on p.id = u.parent
    where ${liveReadable('p')}),
 down as (
   select c.id from public.records c join hit h on c.uuid_4 = h.id
    where not $6::boolean and ${liveReadable('c')}
   union
   select c.id from public.records c join down d on c.uuid_4 = d.id
    where ${liveReadable('c')}),
 served as (
   ${selectTasks(
     `row_number() over (order by r.num_2 nulls last, r.created_at) as ord,
     case when $6::boolean then null else r.uuid_4 end as parent_id,
     (r.id not in (select id from hit) and r.id not in (select id from down)) as context, `,
   )}
    where ${liveReadable('r')}
      and (r.id in (select id from hit) or r.id in (select id from up)
           or r.id in (select id from down)))
 select reach.whole_business, served.* from reach left join served on true
  order by served.ord`;

/**
 * The board's rows the readers may read, and whether they read the whole
 * business, both judged in one statement at one instant: a board says nothing
 * is withheld only when the grant that served its rows reached every task.
 *
 * A board read (not the aggregate to-do scope) serves the tree around what it
 * matched, through the parent slot (`uuid_4`): every live, readable subtask
 * under a matched row, so a parent opens to its subtasks wherever they sit,
 * and every live, readable parent above one, marked as context, so a subtask
 * a filter matches is shown under its parent and never lost. An unreadable
 * step ends the chain there; nothing is served that the readers cannot read.
 */
async function readBoardRows(
  tx: TenantQuery,
  taskTypeId: string,
  board: string | null | TodoScope,
  readers: readonly Subject[] | null,
  identities: { readonly person?: string | undefined; readonly client?: string | undefined },
): Promise<{ readonly rows: readonly BoardRowRead[]; readonly wholeBusiness: boolean }> {
  const aggregate = typeof board === 'object' && board !== null;
  const narrowed = aggregate ? board : identities;
  const read = await tx.query<
    BoardRowRead & { readonly whole_business: boolean; readonly ord: string | null }
  >(BOARD_ROWS, [
    tx.businessId,
    taskTypeId,
    aggregate ? null : board,
    ...readableTaskParams(readers),
    aggregate,
    narrowed.person ?? null,
    narrowed.client ?? null,
  ]);
  return {
    rows: read.filter((row) => row.ord !== null),
    wholeBusiness: read[0]?.whole_business === true,
  };
}

async function withTodoEvidence(
  tx: TenantQuery,
  spine: TaskSpine,
  tasks: readonly BoardRead[],
  readers: readonly Subject[] | null,
): Promise<readonly BoardRead[]> {
  const served = tasks.map((task) => task.id);
  const moves = await movesOf(tx, served, readers);
  const extras = await extrasForTasks(tx, spine, served, readers);
  return tasks.map((task): BoardRead => ({
    ...task,
    todo: {
      ...(extras.get(task.id) ?? { tags: [], waitingComments: 0 }),
      whoseMove: moves.get(task.id) ?? 'Team',
    },
  }));
}

/**
 * Where a served row sits in its tree: its parent when that parent is served
 * too (the id of a task the reader cannot read never leaves in a row), and
 * whether it is only context for a matched subtask.
 */
const treeOf = (row: BoardRowRead, served: ReadonlySet<string>): BoardTreeFields => ({
  ...(row.parent_id !== null && served.has(row.parent_id) ? { parent: row.parent_id } : {}),
  ...(row.context ? { context: true as const } : {}),
});

/**
 * The board's tasks, each with what its cells draw (MP-5-8), and when the
 * newest of them last changed (MP-5-7, P-07). The tasks and the stamp come
 * from one query, so the stamp is of exactly the rows served and a newer task
 * the caller cannot read never moves it; null when no task is served. The
 * ranks are read over the same `readers`' reach, judged in their own statement. A row whose task has an open
 * gate waits for approval, whoever may decide it (MP-5-11). `decidable` is the
 * caller's decide reach; such a row waits on the caller when their
 * `task.decide` of its gate would be admitted (MP-5-12). None when not given.
 * `reader` is the caller's own person, whose agents alone a row carries
 * (Assign to AI), and whose waiting client signals and mentions alone it
 * counts (MP-5-8); null for none.
 */
export async function readBoardStamped(
  tx: TenantQuery,
  taskTypeId: string,
  board: string | null | TodoScope,
  readers: readonly Subject[] | null,
  decidable: DecideReach | null = null,
  reader: string | null = null,
  identities: { readonly person?: string | undefined; readonly client?: string | undefined } = {},
  spine?: TaskSpine,
): Promise<{
  readonly tasks: readonly BoardRead[];
  readonly changedAt: string | null;
  readonly wholeBusiness: boolean;
}> {
  const { rows, wholeBusiness } = await readBoardRows(tx, taskTypeId, board, readers, identities);
  let newest: Date | null = null;
  for (const row of rows) {
    if (newest === null || row.updated_at > newest) newest = row.updated_at;
  }
  // Asked only of the rows served that the reader may still read, judged in
  // each statement, so a gate on a task outside the reader's scope is never
  // read (MP-5-11, MP-5-12), nor a delegation on one (ruling point 9: the
  // reader's own agents; none for an agent), nor anything of a ticket that
  // left its granted map since its row was read.
  const served = rows.map((row) => row.id);
  const nested = new Set(served);
  const gated = await awaitingApproval(tx, served, readers);
  const ranks = await readRanks(tx, taskTypeId, readers);
  const actuals = await readActualMinutes(tx, served, readers);
  const agents = await readBoardAgents(tx, served, reader, readers);
  const comments = await readBoardComments(tx, served, reader, readers);
  const decides = await awaitingTheReader(tx, gated, decidable);
  const tasks = rows.map((row): BoardRead =>
    Object.assign(summaryOf(row), {
      rank: ranks.get(row.id) ?? UNRANKED,
      stage: row.stage,
      clientSet: row.client_set,
      actualMinutes: actuals.get(row.id) ?? 0,
      ...unslottedOf(row),
      statePosition: row.state_position === null ? null : Number(row.state_position),
      waitReason: gated.has(row.id) ? ('needs_approval' as const) : null,
      awaitingDecision: decides.has(row.id),
      ...(agents.get(row.id) ?? NO_AGENTS),
      comments: comments.get(row.id) ?? NO_COMMENTS,
      ...treeOf(row, nested),
    }),
  );
  const projected = spine === undefined ? tasks : await withTodoEvidence(tx, spine, tasks, readers);
  return { tasks: projected, changedAt: newest?.toISOString() ?? null, wholeBusiness };
}

/**
 * The Ad hoc default a new time entry on this task takes (MP-4-10, CS-4.9):
 * the task's own mark, and false for a task never marked. It is the one value
 * the timer and the log read, so an entry cannot start from a different
 * answer than the task page shows. Scoped by the business the session set: a
 * task in another business is not here, and takes false.
 */
export async function adHocDefault(
  tx: TenantQuery,
  taskTypeId: string,
  recordId: string,
): Promise<boolean> {
  if (!isUuid(recordId)) return false;
  const rows = await tx.query<{ readonly ad_hoc: boolean | null }>(
    `select r.bool_2 as ad_hoc from public.records r
      where r.business_id = $1 and r.record_type_id = $2 and r.id = $3 and r.deleted_at is null`,
    [tx.businessId, taskTypeId, recordId],
  );
  return rows[0]?.ad_hoc === true;
}

/**
 * Everyone outside the business's membership holding a live read share on
 * this task. Client access (MP-4-10, R45) is on exactly when this is not
 * empty: the tick on the task read and the withdrawal in
 * `commands/tasks-client-access.ts` read this one list. Live is the grant
 * check's own walk (`EFFECTIVE_GRANTS`), so a share whose parent was revoked or
 * lapsed counts for nothing here, as it counts for nothing to its holder.
 */
export async function outsideHolders(
  tx: TenantQuery,
  recordId: string,
): Promise<readonly string[]> {
  const rows = await tx.query<{ readonly person_id: string }>(
    `${EFFECTIVE_GRANTS}
     select distinct g.subject_id as person_id
       from effective g
      where g.business_id = $1 and g.subject_kind = 'person'
        and g.scope_kind = 'record' and g.scope_id = $2
        and g.collection = 'task' and g.action = 'read'
        and not exists (select 1 from public.memberships m
                         where m.business_id = g.business_id and m.person_id = g.subject_id
                           and m.active)
      order by 1`,
    [tx.businessId, recordId],
  );
  return rows.map((row) => row.person_id);
}
