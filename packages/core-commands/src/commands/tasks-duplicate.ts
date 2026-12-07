// SPDX-License-Identifier: AGPL-3.0-only
//
// `task.duplicate`: Duplicate without contents (MP-4-8, CS-4.12, owner lines
// 75 and 76).
//
// Once a task has content its client is locked, and the way to serve another
// client is a new task from the bare shell: the old task's type for the chosen
// client, the title and one subtask per step name as the person edited them,
// and nothing else. Only the old task's type and client are read; it is untouched.
//
// The three asks of the authority are made in the transaction that creates the
// task, with the caller's task grants held for share: `task:read` on the old
// task at record scope, as `task.read` asks it; `task:write` at the chosen
// client (party scope, or the business when there is none); and `task:share`
// there when it differs from the old task's (none counts as a client), since
// that moves the work across clients (ORCH57B11, REVIEW-2D-2). All three are
// asked again after the last write's wait (#444). An agent never reaches this:
// the row is person-only on every surface.
//
// The carried text guard comes from here, so every surface gives one answer: a
// title or step name that names the old task's client (its name in the client
// model) is refused naming the fields, never the name, until the person confirms.
//
// The new task records where it came from as a `duplicated_from` link to the
// old task. `task.read` shows that id only to a reader who holds read on the
// old task (`reads/tasks.ts`), so the new client's people learn nothing of it.

import {
  clientsReached,
  deriveSource,
  isClientLive,
  isRecordsRefusal,
  isUuid,
  nextTaskKey,
  planTaskPlacement,
  subjectsOf,
  newTaskState,
} from '../../../core-records/src/index.ts';
import type { Scope, TenantQuery } from '../../../core-records/src/index.ts';
import {
  checkAuthorityAt,
  holdCoveringGrants,
  lockedInstant,
} from '../../../core-runtime/src/index.ts';
import { randomUUID } from 'node:crypto';
import { refuseCommand, refuseNotFound, type CommandRefusal } from './refusal.ts';
import { storableText } from './values.ts';
import { applied, isRefused, refused, type HandlerOutcome } from './outcome.ts';
import { createTask } from './tasks-write.ts';
import type { CommandContext } from './context.ts';
import type { CommandRequest } from './requests.ts';

type DuplicateRequest = Extract<CommandRequest, { command: 'task.duplicate' }>;

/** The link the new task carries to the task it was duplicated from. */
export const DUPLICATED_FROM = 'duplicated_from';

/** The most step names one duplicate takes, and the longest name. */
const STEP_LIMIT = 200;
const TEXT_LIMIT = 500;

/** The edited shell, checked, with the client lower-cased as the uuid cast answers. */
interface Shell {
  readonly client: string | null;
  readonly title: string;
  readonly stepNames: readonly string[];
}

const usable = (text: unknown): text is string =>
  typeof text === 'string' && text.trim() !== '' && text.length <= TEXT_LIMIT && storableText(text);

/** The shell as sent, or the refusal naming what is not usable. */
function checkShell(request: DuplicateRequest): Shell | CommandRefusal {
  if (request.client !== null && !isUuid(request.client)) return refuseNotFound();
  if (!usable(request.title)) {
    return refuseCommand(
      'FIELD_VALUE_INVALID',
      ['title'],
      [`Send the new task's title: 1 to ${String(TEXT_LIMIT)} characters.`],
    );
  }
  const steps = request.stepNames;
  if (!Array.isArray(steps) || steps.length > STEP_LIMIT) {
    return refuseCommand(
      'FIELD_VALUE_INVALID',
      ['stepNames'],
      [`Send stepNames as a list of at most ${String(STEP_LIMIT)} names, [] for none.`],
    );
  }
  const bad = steps.flatMap((name, index) => (usable(name) ? [] : [`stepNames.${String(index)}`]));
  if (bad.length > 0) {
    return refuseCommand('FIELD_VALUE_INVALID', bad, [
      `Each step name is 1 to ${String(TEXT_LIMIT)} characters.`,
    ]);
  }
  return {
    client: request.client === null ? null : request.client.toLowerCase(),
    title: request.title,
    stepNames: steps as string[],
  };
}

/**
 * Text as the guard compares it: compatibility forms folded (full-width
 * letters), invisible format characters dropped, case folded and every run
 * of whitespace one space, so a spacing, case or width trick is the name.
 */
function folded(text: string): string {
  return text
    .normalize('NFKC')
    .replaceAll(/\p{Cf}/gu, '')
    .toLowerCase()
    .replaceAll(/\s+/gu, ' ')
    .trim();
}

/**
 * The old client's name, folded, from the business's client model (C32), and
 * only when the caller may read it: `client.list`'s rule, a grant across the
 * business or on that client. A caller held to the old task alone is never
 * told which text is the client's name, so the guard is no oracle for it.
 * The model records no alias yet; an alias joins the list when it does.
 */
async function clientNames(
  tx: TenantQuery,
  context: CommandContext,
  client: string | null,
): Promise<readonly string[]> {
  if (client === null) return [];
  const reached = (await clientsReached(tx, subjectsOf(context.session))) ?? [];
  return reached
    .filter((one) => one.clientId === client)
    .map((one) => folded(one.name))
    .filter((one) => one !== '');
}

/** The carried fields that name the old client, sorted; empty when none does. */
async function namingFields(
  tx: TenantQuery,
  context: CommandContext,
  oldClient: string | null,
  shell: Shell,
): Promise<readonly string[]> {
  const names = await clientNames(tx, context, oldClient);
  if (names.length === 0) return [];
  const fields: [string, string][] = [
    ['title', shell.title],
    ...shell.stepNames.map((name, index): [string, string] => [`stepNames.${String(index)}`, name]),
  ];
  return fields
    .filter(([, text]) => names.some((name) => folded(text).includes(name)))
    .map(([field]) => field)
    .toSorted();
}

/**
 * The old task's type and client, read under a share lock so it cannot be
 * purged while the link to it is written. Live only: a trashed task is
 * answered as a missing one. So is any task when the chosen client is not one
 * of this business's and live: another's, a made-up id, an archived one (#2209).
 */
async function readOld(
  tx: TenantQuery,
  taskTypeId: string,
  oldId: string,
  chosen: string | null,
): Promise<{ readonly typeId: string; readonly client: string | null } | undefined> {
  const rows = await tx.query<{ readonly type_id: string; readonly client: string | null }>(
    `select record_type_id as type_id, uuid_7::text as client from public.records
      where business_id = $1 and record_type_id = $2 and id = $3 and deleted_at is null
      for share`,
    [tx.businessId, taskTypeId, oldId],
  );
  const row = rows[0];
  if (row === undefined || (chosen !== null && !(await isClientLive(tx, chosen)))) return undefined;
  return { typeId: row.type_id, client: row.client };
}

/** The old task as `authorise` admitted it, and its grants asked again at a later clock. */
type Admitted = NonNullable<Awaited<ReturnType<typeof readOld>>> & {
  readonly askAgain: (at: string) => Promise<CommandRefusal | null>;
};

/**
 * The authority, asked with the caller's task grants held for share (grants
 * before records, as `task.decide` holds them), each answer resting on a grant
 * held here: a revocation that committed first is seen, and one that comes
 * second waits for this transaction. Read and write are asked before the old
 * task's row is locked, so a caller who cannot read it takes no lock on it;
 * then all three, share last of the client read under that lock, at the clock
 * after it (#444). Answers the old task with `askAgain`, for the writes' own
 * waits (the sibling-rank lock, the key), or the refusal.
 */
async function authorise(
  tx: TenantQuery,
  context: CommandContext,
  oldId: string,
  client: string | null,
): Promise<CommandRefusal | Admitted> {
  const subjects = subjectsOf(context.session);
  const there: Scope =
    client === null ? { kind: 'business', id: null } : { kind: 'party', id: client };
  const held = new Set(await holdCoveringGrants(tx, subjects, 'task'));
  const ask = async (action: 'read' | 'write' | 'share', scope: Scope, at: string) => {
    const decision = await checkAuthorityAt(
      tx,
      subjects,
      { collection: 'task', action, scope },
      at,
    );
    if (!decision.ok) return decision.refusal;
    if (decision.value.some((grant) => held.has(grant.id))) return null;
    const words = ['no live grant covers it', 'ask a holder who may delegate'];
    return refuseCommand('SCOPE_NOT_GRANTED', [], words);
  };
  const readAndWrite = async (at: string) =>
    (await ask('read', { kind: 'record', id: oldId }, at)) ?? (await ask('write', there, at));
  const before = await readAndWrite(await lockedInstant(tx));
  if (before !== null) return before;
  const old = await readOld(tx, context.spine.taskTypeId, oldId, client);
  if (old === undefined) return (await readAndWrite(await lockedInstant(tx))) ?? refuseNotFound();
  const askAgain = async (at: string) =>
    (await readAndWrite(at)) ?? (old.client === client ? null : await ask('share', there, at));
  return (await askAgain(await lockedInstant(tx))) ?? { ...old, askAgain };
}

/** The new top-level task: the shell's title, the chosen client, the server's placement. */
async function insertShell(
  tx: TenantQuery,
  context: CommandContext,
  typeId: string,
  shell: Shell,
): Promise<{ readonly id: string; readonly key: string } | CommandRefusal> {
  const placement = await planTaskPlacement(tx, typeId, { parentId: null, board: null });
  if (isRecordsRefusal(placement)) return placement;
  // A new task starts Active (#2582); the insert stamps its start date with it.
  const first = newTaskState(context.spine.states);
  const state = first?.id;
  const id = randomUUID();
  const data: Record<string, unknown> = {
    title: shell.title,
    key: await nextTaskKey(tx, typeId),
    source: deriveSource('person', context.entryPoint),
    board_rank: placement.boardRank,
    ...(state === undefined ? {} : { state }),
    ...(shell.client === null ? {} : { client: shell.client }),
  };
  await tx.query(
    `insert into public.records (business_id, id, record_type_id, data)
     values ($1, $2, $3, $4::jsonb || case
       when $5::boolean then jsonb_build_object('started_at', now()::text)
       else '{}'::jsonb
     end)`,
    [tx.businessId, id, typeId, data, first?.machineCategory === 'started'],
  );
  return { id, key: String(data['key']) };
}

/** `task.duplicate`: the checks, then the shell, its steps and its link, in one act. */
export async function duplicateTask(
  tx: TenantQuery,
  context: CommandContext,
  request: DuplicateRequest,
): Promise<HandlerOutcome> {
  const shell = checkShell(request);
  if ('code' in shell) return refused(shell);
  const oldId = request.recordId.toLowerCase();
  const old = await authorise(tx, context, oldId, shell.client);
  if ('code' in old) return refused(old);

  const naming = await namingFields(tx, context, old.client, shell);
  if (naming.length > 0 && request.confirmCarried !== true) {
    return refused(
      refuseCommand('CARRIED_TEXT_NAMES_CLIENT', naming, [
        'Each field named carries text that names the old task’s client.',
        'Edit it out, or send confirmCarried: true to create the task as sent.',
      ]),
    );
  }

  const made = await insertShell(tx, context, old.typeId, shell);
  if ('code' in made) return refused(made);
  for (const title of shell.stepNames) {
    // oxlint-disable-next-line no-await-in-loop -- each step is ranked after the one before
    const step = await createTask(tx, context, {
      command: 'task.create',
      operationId: request.operationId,
      fields: { title },
      parentId: made.id,
    });
    if (isRefused(step)) return step;
  }
  await tx.query(
    `insert into public.record_links (business_id, id, link_type, from_record_id, to_record_id)
     values ($1, $2, $3, $4, $5)`,
    [tx.businessId, randomUUID(), DUPLICATED_FROM, made.id, oldId],
  );
  // After the last write's wait: a grant that lapsed while the shell waited
  // for its rank refuses, and the envelope's savepoint takes every write back.
  const still = await old.askAgain(await lockedInstant(tx));
  if (still !== null) return refused(still);
  const rows = await tx.query<{ readonly revision: string }>(
    `select revision::text as revision from public.records where business_id = $1 and id = $2`,
    [tx.businessId, made.id],
  );
  return applied(made.id, Number(rows[0]?.revision), { taskId: made.id, key: made.key });
}
