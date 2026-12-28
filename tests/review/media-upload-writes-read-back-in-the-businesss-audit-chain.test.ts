// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: #2123 audit: a start, a parts ask, a refused completion, a completion and an abandon each leave one row in the business's chain, in order, naming caller and review; the chain still verifies.
//
// #2123: each media upload command leaves one audit row in the business's one chain, in the
// command's own transaction: a start, a parts ask, a completion and an abandon, each applied
// and naming its caller, and the review it wrote for the writes; a completion refused before
// every part is sent leaves its refused row with its code and writes nothing else. The rows read
// back in order and the chain still adds up.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import {
  readAuditEvents,
  verifyAuditChain,
} from '../../packages/core-commands/src/commands/audit.ts';
import { c35World, type C35World } from './c35-world.ts';
import {
  applied,
  mediaCommands,
  outcome,
  type MediaCommands,
  mediaStore,
} from './media-command-world.ts';

const serverUrl = databaseUrlFromEnvironment();
if (serverUrl === undefined) console.warn('#2123 media audit: DATABASE_URL is unset.');

let w: C35World;
let media: MediaCommands;

beforeAll(async () => {
  if (serverUrl === undefined) return;
  w = await c35World('m2123audit');
  media = mediaCommands(w, mediaStore());
}, 120_000);
afterAll(async () => {
  if (serverUrl !== undefined) await w.world.drop();
});

describe.skipIf(serverUrl === undefined)('media uploads in the audit chain', () => {
  it('reads back started, parts, refused, completed and abandoned in order, the chain intact', async () => {
    const started = applied(await media.start(w.ava, w.taskA), 'start');
    const assetId = String(started['assetId']);
    const reviewId = String(started['reviewId']);
    expect(outcome(await media.complete(w.ava, assetId))).toBe('UPLOAD_INCOMPLETE');
    const second = await media.sent(w.taskA);
    expect(outcome(await media.complete(w.ava, second.assetId))).toBe('applied');
    expect(outcome(await media.abandon(w.ava, assetId))).toBe('applied');

    const { events, chain } = await w.world.db.app.withBusiness(w.world.business, async (tx) => ({
      events: await readAuditEvents(tx),
      chain: await verifyAuditChain(tx),
    }));
    const rows = events
      .filter((event) => event.command.startsWith('media.'))
      .map((event) => ({
        command: event.command,
        outcome: event.outcome,
        code: event.refusal_code,
        subject: event.subject_record_id,
        actor: event.actor_id,
      }));
    const row = (command: string, subject: string | null, code: string | null = null) => ({
      command,
      outcome: code === null ? 'applied' : 'refused',
      code,
      subject,
      actor: w.ava.actorId,
    });
    expect(rows).toStrictEqual([
      row('media.upload_start', reviewId),
      row('media.upload_complete', null, 'UPLOAD_INCOMPLETE'),
      row('media.upload_start', reviewId),
      row('media.upload_parts', null),
      row('media.upload_complete', reviewId),
      row('media.upload_abandon', reviewId),
    ]);
    expect(chain.intact).toBe(true);
  });
});
