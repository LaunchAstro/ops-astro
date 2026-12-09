// SPDX-License-Identifier: AGPL-3.0-only
//
// #2123: the media upload commands through the real door, gate and envelope (`executeCommand`)
// on C35's world, each call run with the store stand-in as the deployment's media store
// (`withMediaStore`, the seam `apps/api/server.ts` sets from `ApiConfig.mediaStore`). A racing
// call runs on a connection of its own (`on`), so the waits are real Postgres waits.

import { randomUUID } from 'node:crypto';
import { executeCommand } from '../../packages/core-commands/src/commands/envelope.ts';
import { withMediaStore } from '../../packages/core-commands/src/index.ts';
import type { CommandResult } from '../../packages/core-commands/src/commands/register-store.ts';
import { isCommandRefusal } from '../../packages/core-commands/src/commands/refusal.ts';
import type { Database } from '../../packages/core-records/src/index.ts';
import type { Member } from '../commands/fixture.ts';
import type { C35World } from './c35-world.ts';
import { mediaStoreDouble, type MediaStoreDouble } from './media-store-double.ts';
import { mp4Of } from './media-fixtures.ts';
import { renderOf } from './media-world.ts';

/** A review render the upload contract admits (quarantined until its scan). */
export const BODY: Uint8Array = mp4Of({ codec: 'avc1', timescale: 25, delta: 1, frames: 10 });

/** The stand-in, its parts large enough that `BODY` is sent in one ask. */
export const mediaStore = (): MediaStoreDouble => mediaStoreDouble(64);

type Body = Readonly<Record<string, unknown>>;

/** Where a call runs: its business (alpha unless told) and its database (the world's pool). */
export interface At {
  readonly business?: string;
  readonly db?: Database;
}

export interface MediaCommands {
  /** `media.upload_start` on `taskId`, a review render of `BODY` unless `over` says otherwise. */
  start(member: Member, taskId: unknown, over?: Body, at?: At): Promise<CommandResult>;
  parts(member: Member, assetId: unknown, want?: unknown, at?: At): Promise<CommandResult>;
  complete(member: Member, assetId: unknown, at?: At): Promise<CommandResult>;
  abandon(member: Member, assetId: unknown, at?: At): Promise<CommandResult>;
  /** A start by `member` (ava unless told) on `taskId`, every part of `BODY` sent. */
  sent(taskId: string, member?: Member, at?: At): Promise<{ assetId: string; reviewId: string }>;
}

/** An applied call's detail, or a throw naming the refusal. */
export function applied(result: CommandResult, what: string): Record<string, unknown> {
  if (isCommandRefusal(result)) throw new Error(`${what} refused ${result.code}`);
  return result.detail as Record<string, unknown>;
}

/** A call's refusal code, or `applied`. */
export const outcome = (result: CommandResult): string =>
  isCommandRefusal(result) ? result.code : 'applied';

export function mediaCommands(w: C35World, store: MediaStoreDouble): MediaCommands {
  const call = async (member: Member, body: Body, at: At = {}): Promise<CommandResult> =>
    await withMediaStore(
      store,
      async () =>
        await executeCommand(
          at.db ?? w.world.db.app,
          at.business ?? w.world.business,
          member.presented,
          'api',
          { operationId: randomUUID(), ...body } as never,
        ),
    );
  const commands: MediaCommands = {
    start: async (member, taskId, over = {}, at = {}) =>
      await call(member, { command: 'media.upload_start', taskId, ...renderOf(BODY), ...over }, at),
    parts: async (member, assetId, want = 4, at = {}) =>
      await call(member, { command: 'media.upload_parts', assetId, want }, at),
    complete: async (member, assetId, at = {}) =>
      await call(member, { command: 'media.upload_complete', assetId }, at),
    abandon: async (member, assetId, at = {}) =>
      await call(member, { command: 'media.upload_abandon', assetId }, at),
    sent: async (taskId, member = w.ava, at = {}) => {
      const started = applied(await commands.start(member, taskId, {}, at), 'start');
      const assetId = String(started['assetId']);
      const want = Number(started['partCount']);
      const parts = applied(await commands.parts(member, assetId, want, at), 'parts');
      for (const part of parts['signed'] as readonly { partNumber: number; url: string }[]) {
        const from = (part.partNumber - 1) * store.partBytes;
        store.send('PUT', part.url, BODY.subarray(from, from + store.partBytes));
      }
      return { assetId, reviewId: String(started['reviewId']) };
    },
  };
  return commands;
}

/** Every media row in every business, one digest per table, as the administrator reads them. */
export const mediaState = async (w: C35World): Promise<readonly unknown[]> =>
  await Promise.all(
    (['reviews', 'review_revisions', 'review_media_assets'] as const).map(
      async (table) =>
        await w.world.db.admin.execute(
          `select md5(coalesce(string_agg(t::text, '|' order by t::text), '')) as digest
             from public.${table} t`,
        ),
    ),
  );

/** The state of one asset, as the administrator reads it. */
export const assetState = async (w: C35World, assetId: string): Promise<string | undefined> =>
  (
    await w.world.db.admin.execute<{ readonly state: string }>(
      'select state from public.review_media_assets where id = $1',
      [assetId],
    )
  )[0]?.state;
