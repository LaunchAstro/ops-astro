// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: #2123 first-client gate: the four media upload commands class client-data; with the gate shut, start, parts and complete are refused GATE_SHUT, change no media row and ask the store nothing, and abandon still applies as a stop control, aborting the store upload.
//
// #2123 (D2123-4): the four media upload commands take in client media or reach the media
// store for a client, so the catalogue classes each `client-data`. With the first-client gate
// shut, starting, signing parts and completing are refused `GATE_SHUT` in plain words, change no
// media row and ask the store nothing. Abandoning is a stop control: an upload started while the
// gate was open can still be abandoned, which clears its store upload. The control: the same
// calls apply with the gate open. The world is a fresh database, so the installation's mode is
// its own.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { isCommandRefusal } from '../../packages/core-commands/src/commands/refusal.ts';
import { COMMAND_EFFECTS, classOf } from '../../packages/core-wire/src/index.ts';
import { GATE_ITEMS } from '../../packages/core-commands/src/index.ts';
import { gateRecordBody } from '../acceptance/role-case-gate-bodies.ts';
import { c35World, type C35World } from './c35-world.ts';
import type { MediaStoreDouble } from './media-store-double.ts';
import {
  applied,
  assetState,
  mediaCommands,
  mediaState,
  outcome,
  type MediaCommands,
  mediaStore,
} from './media-command-world.ts';

const serverUrl = databaseUrlFromEnvironment();
if (serverUrl === undefined) console.warn('#2123 media gate: DATABASE_URL is unset.');

let w: C35World;
let store: MediaStoreDouble;
let media: MediaCommands;

beforeAll(async () => {
  if (serverUrl === undefined) return;
  w = await c35World('m2123gate');
  store = mediaStore();
  media = mediaCommands(w, store);
}, 120_000);
afterAll(async () => {
  if (serverUrl !== undefined) await w.world.drop();
});

/** Real data with phone alerts reopened: every item recorded, the move made, one reopened. */
async function shutGateOnPhoneAlerts(): Promise<void> {
  const admin = w.world.db.admin;
  const items = GATE_ITEMS.map((item) => gateRecordBody(item));
  await admin.execute('update ops.installation set operator_business_id = $1', [w.world.business]);
  await admin.execute(
    `insert into ops.gate_items (item, evidence, statement)
     select * from unnest($1::text[], $2::text[], $3::text[]) on conflict (item) do nothing`,
    [
      items.map((one) => one['item']),
      items.map((one) => one['evidence']),
      items.map((one) => one['statement'] ?? null),
    ],
  );
  await admin.execute("update ops.installation set mode = 'real'");
  await admin.execute("delete from ops.gate_items where item = 'phone-alerts'");
  expect(
    await admin.execute('select mode, open_items from public.first_client_readiness()'),
  ).toEqual([{ mode: 'real', open_items: ['phone-alerts'] }]);
}

const MEDIA = [
  'media.upload_start',
  'media.upload_parts',
  'media.upload_complete',
  'media.upload_abandon',
] as const;

describe.skipIf(serverUrl === undefined)('media uploads and the first-client gate', () => {
  it('classes every media upload command client-data', () => {
    for (const name of MEDIA) expect(classOf(COMMAND_EFFECTS[name]), name).toBe('client-data');
  });

  it('with phone alerts reopened, start, parts and complete are refused GATE_SHUT; abandon still applies', async () => {
    // The control, gate open: a whole upload applies, and a second is started to abandon later.
    const done = await media.sent(w.taskA);
    expect(outcome(await media.complete(w.ava, done.assetId))).toBe('applied');
    const open = await media.sent(w.taskA);
    const waiting = String(applied(await media.start(w.ava, w.taskA), 'start')['assetId']);

    await shutGateOnPhoneAlerts();
    const attempts = [
      async () => await media.start(w.ava, w.taskA),
      async () => await media.parts(w.ava, waiting),
      async () => await media.complete(w.ava, open.assetId),
    ];
    for (const attempt of attempts) {
      // oxlint-disable-next-line no-await-in-loop -- each attempt is measured alone
      const before = await mediaState(w);
      const calls = store.calls.length;
      // oxlint-disable-next-line no-await-in-loop
      const refused = await attempt();
      expect(outcome(refused)).toBe('GATE_SHUT');
      if (!isCommandRefusal(refused)) continue;
      expect(refused.names).toStrictEqual(['phone-alerts']);
      expect(refused.fixes.join(' ')).toMatch(/real client data/u);
      // oxlint-disable-next-line no-await-in-loop
      expect(await mediaState(w)).toStrictEqual(before);
      expect(store.calls.slice(calls)).toStrictEqual([]);
    }

    // A stop control: the open upload is abandoned and its store upload aborted.
    const calls = store.calls.length;
    expect(outcome(await media.abandon(w.ava, open.assetId))).toBe('applied');
    expect(store.calls.slice(calls)).toStrictEqual(['abort']);
    expect(await assetState(w, open.assetId)).toBe('abandoned');
  });
});
