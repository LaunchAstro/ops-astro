// SPDX-License-Identifier: AGPL-3.0-only
//
// What a command is handed, held apart from the thing that hands it over.
//
// These three types and `readTaskSpine` are not in `handlers.ts`, beside the
// dispatch, because that would put every command module in a cycle with the
// dispatch that calls it: `handlers.ts` imports `tasks-write.ts` for the work,
// and `tasks-write.ts` would import `handlers.ts` back for the shape of its
// own argument. A cycle has no entry point, and this tree's dependency rules
// refuse one (`.dependency-cruiser.cjs`, `no-circular`). So the shape lives
// here, in the module both sides depend on, and the dispatch stays where the
// exported surface check reads it from.

import { commandMediaStore } from '../../../core-records/src/index.ts';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { ImportCommandRunner } from './client-import-runner.ts';
import type { Carrier } from '../../../core-custody/src/index.ts';
import {
  readTaskStates,
  TASK_TYPE_KEY,
  TASK_STATE_TYPE_KEY,
  COMMENT_TYPE_KEY,
} from '../../../core-records/src/index.ts';
import type {
  CommandRefusal,
  EntryPoint,
  ObjectTransfers,
  Scope,
  Session,
  TaskStateRow,
  TenantQuery,
} from '../../../core-records/src/index.ts';
import type { CommandDeclaration } from '../../../core-wire/src/index.ts';

/** The task type's identifiers, read rather than installed. */
export interface TaskSpine {
  readonly taskTypeId: string;
  readonly taskStateTypeId: string;
  /**
   * The comment type, when this business has one.
   *
   * Optional, and deliberately not part of the pair above: a business seeded
   * before `task_comment` was installed has a task spine and no comment type,
   * and `task.comment` refusing `DEPENDENCY_NOT_LANDED` there is a truthful
   * answer where raising would call a missing record type a fault in the
   * caller's request.
   */
  readonly taskCommentTypeId: string | undefined;
  readonly states: readonly TaskStateRow[];
}

/** The record a targeted command was aimed at, read before the handler runs. */
export interface TaskRow {
  readonly id: string;
  readonly revision: number;
  readonly data: Readonly<Record<string, unknown>>;
  readonly deleted_at: Date | null;
  readonly trash_batch_id: string | null;
}

export interface CommandContext {
  readonly preparingReferenceRemoval?: true;
  /** Only the person client.import handler receives this bounded command composition. */
  readonly importCommand?: ImportCommandRunner;
  readonly session: Session;
  readonly declaration: CommandDeclaration;
  readonly entryPoint: EntryPoint;
  readonly spine: TaskSpine;
  /** Present exactly when the declaration targets an existing record. */
  readonly target: TaskRow | undefined;
  /**
   * Where `askedAgain` asks the target's grant, when that is not the task itself. Only
   * `completeStepTask` (#4240) sets it, to the client a step's result was asked at. Never a body.
   */
  readonly askedAt?: Scope;
  /** The deployment's model agent and its people (#1531), from the composition root, never a body. */
  readonly carrier: Carrier | undefined;
  /**
   * The person envelope's own judgement at commit (`envelope.ts` `standsNow`), asked early by a
   * write that acts outside the database (#2123, the media store) before it acts: the sign-in with
   * its ending keys held to commit, the credential, and the grant and step-up the door asked.
   * Absent on any other entry.
   */
  readonly standsNow?: () => Promise<CommandRefusal | undefined>;
}

const deployment = new AsyncLocalStorage<Carrier | undefined>();

/** Runs `run` with the deployment's carrier, as `withRuntimeKeys` runs it with the keys. */
export function withCarrier<T>(carrier: Carrier | undefined, run: () => T): T {
  return deployment.run(carrier, run);
}

/** The carrier of the composition this command runs under, if it has one. */
export const deploymentCarrier = (): Carrier | undefined => deployment.getStore();

const saveOrder = new AsyncLocalStorage<string | undefined>();

/**
 * Runs `run` with the save-order header its request came with (`save-order.ts`,
 * #716). Beside the request and never in it: the register compares two attempts
 * of one operation on what they ask for, and a retry answered by a server from
 * before the header must still be the same request.
 */
export function withSaveOrder<T>(order: string | undefined, run: () => T): T {
  return saveOrder.run(order, run);
}

/** The save-order header of the request this command answers, as it was sent. */
export const sentSaveOrder = (): string | undefined => saveOrder.getStore();

export type MediaStoreSource = ObjectTransfers | ((businessId: string) => ObjectTransfers);
interface CarriedStore {
  readonly store: MediaStoreSource | undefined;
  readonly budgetMs: number;
}
const mediaStores = new AsyncLocalStorage<CarriedStore>();
const referenceStores = new AsyncLocalStorage<CarriedStore>();

export function withMediaStore<T>(
  store: MediaStoreSource | undefined,
  run: () => T,
  budgetMs = 30_000,
): T {
  return mediaStores.run({ store, budgetMs }, run);
}

/**
 * The store of clients' References alone (#4004). The review media commands never ask for it, so a
 * deployment that connects References opens no upload that no switch holds and nothing scans.
 */
export function withReferenceStore<T>(
  store: MediaStoreSource | undefined,
  run: () => T,
  budgetMs = 30_000,
): T {
  return referenceStores.run({ store, budgetMs }, run);
}

const storeOf = (
  carried: CarriedStore | undefined,
  businessId: string,
): ObjectTransfers | undefined => {
  if (carried?.store === undefined) return undefined;
  const { store, budgetMs } = carried;
  return commandMediaStore(typeof store === 'function' ? store(businessId) : store, budgetMs);
};

export const deploymentMediaStore = (businessId: string): ObjectTransfers | undefined =>
  storeOf(mediaStores.getStore(), businessId);

export const deploymentReferenceStore = (businessId: string): ObjectTransfers | undefined =>
  storeOf(referenceStores.getStore(), businessId);

/**
 * The type's identifiers for this business.
 *
 * It reads and does not install. An installation whose task type is missing is
 * a deployment fault rather than a caller's mistake, so it raises: the audit
 * event records the attempt as failed and the caller gets an error rather than
 * a refusal that suggests they did something wrong.
 */
export async function readTaskSpine(tx: TenantQuery): Promise<TaskSpine> {
  const rows = await tx.query<{ readonly key: string; readonly id: string }>(
    `select key, id from record_types where business_id = $1 and key = any($2::text[])`,
    [tx.businessId, [TASK_TYPE_KEY, TASK_STATE_TYPE_KEY, COMMENT_TYPE_KEY]],
  );
  const taskTypeId = rows.find((row) => row.key === TASK_TYPE_KEY)?.id;
  const taskStateTypeId = rows.find((row) => row.key === TASK_STATE_TYPE_KEY)?.id;
  if (taskTypeId === undefined || taskStateTypeId === undefined) {
    throw new Error(
      'readTaskSpine: this business has no task type. Run installTaskSpine before serving it.',
    );
  }
  return {
    taskTypeId,
    taskStateTypeId,
    taskCommentTypeId: rows.find((row) => row.key === COMMENT_TYPE_KEY)?.id,
    states: await readTaskStates(tx, taskStateTypeId),
  };
}
