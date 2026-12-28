// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: A delegation never carries a key no agent may hold, at its edges (#2649): run asked for manage or share alone is refused DELEGATION_WIDENS naming the pair and the run ceiling; a collection named __proto__, toString or constructor is refused at the mint, both child mints and a call, never a TypeError; a pickup asking nothing its launch carries is refused and writes nothing.
/* eslint-disable max-lines-per-function -- one world, its proofs in order */
//
// A delegation never carries a key no agent may hold, at its edges: `run`
// asked for `manage` or `share` alone is refused once, naming the pair and the
// run ceiling's words; a collection named for an object's own property
// (`__proto__`, `toString`, `constructor`) is refused at every mint and at a
// call, never a TypeError; a pickup asking nothing its launch carries is
// refused. Each at the mint, a helper child and a pickup child. The world is
// `delegation-agent-keys-world.ts`. Every name and id is made up.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Action } from '../../packages/core-records/src/authority/grants.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import {
  buildKeysWorld,
  EVERY_MINT,
  keysHelpers,
  type KeysWorld,
} from './delegation-agent-keys-world.ts';

const serverUrl = databaseUrlFromEnvironment();

let world: KeysWorld | undefined;
const theWorld = (): KeysWorld => {
  if (world === undefined) throw new Error('the world is built in beforeAll');
  return world;
};

describe.skipIf(serverUrl === undefined)(
  'a delegation refuses run keys no agent holds and odd collection names',
  () => {
    let agent: string;
    let helper: string;

    beforeAll(async () => {
      world = await buildKeysWorld();
      ({ agent, helper } = world);
    }, 60_000);

    afterAll(async () => {
      await world?.db.drop();
    });

    const { delegationsOf, preRuleRow, ask, MINTS } = keysHelpers(theWorld);

    describe('run asked for a key no agent holds', () => {
      // Sol round 2, S2655-4: run asked for manage or share alone was told
      // only the ceiling's words, never which pair no agent holds.
      it.each(EVERY_MINT.flatMap((how) => (['manage', 'share'] as const).map((a) => [how, a])))(
        'the %s refuses run:%s once, naming the pair and the ceiling, and writes nothing',
        async (how, action) => {
          const before = (await delegationsOf(agent)) + (await delegationsOf(helper));
          const minted = await MINTS[how as keyof typeof MINTS](['run'], [action as Action]);
          expect(minted.ok || minted.refusal.code).toBe('DELEGATION_WIDENS');
          if (minted.ok) return;
          const words = minted.refusal.fixes.join(' ');
          expect(words).toContain(`no agent holds run:${action}`);
          expect(words).toContain('run carries write only');
          // The launch each child mint stands on is the only new row.
          const after = (await delegationsOf(agent)) + (await delegationsOf(helper));
          expect(after - before).toBe(how === 'mint' ? 0 : 1);
        },
      );

      // Sol's fix check, S2655-6: with run bare beside a collection whose pair
      // no agent holds, the refusal named only the run ceiling.
      it.each(EVERY_MINT)(
        'the %s refusing run beside billing names billing:read and the ceiling',
        async (how) => {
          const minted = await MINTS[how](['billing', 'run'], ['read']);
          expect(minted.ok || minted.refusal.code).toBe('DELEGATION_WIDENS');
          if (minted.ok) return;
          const words = minted.refusal.fixes.join(' ');
          expect(words).toContain('no agent holds billing:read');
          expect(words).toContain('run carries write only');
        },
      );
    });

    describe("a collection named for an object's own property", () => {
      // Sol round 2, S2655-5: the run ceiling was read before the key's
      // shape, and without an own-property check, so these names threw a
      // TypeError where a refusal belongs.
      it.each(
        EVERY_MINT.flatMap((how) => (['__proto__', 'toString'] as const).map((c) => [how, c])),
      )('the %s refuses %s as a key no agent holds, not a TypeError', async (how, collection) => {
        const minted = await MINTS[how as keyof typeof MINTS]([collection], ['read']);
        expect(minted.ok || minted.refusal.code).toBe('DELEGATION_WIDENS');
        if (minted.ok) return;
        expect(minted.refusal.fixes.join(' ')).toContain(`no agent holds ${collection}:read`);
      });

      it.each(EVERY_MINT)(
        'the %s refuses constructor, a key-shaped name, as a refusal, not a TypeError',
        async (how) => {
          const minted = await MINTS[how](['constructor'], ['read']);
          expect(minted.ok).toBe(false);
        },
      );

      // With the shape check passed, a pickup keeps only the collections its
      // launch carries; asking none of them left nothing to write, and the
      // insert threw on the table's own check.
      it('a pickup asking only collections its launch does not carry is refused, and writes no child', async () => {
        const before = await delegationsOf(helper);
        const child = await MINTS.pickup(['record'], ['read']);
        expect(child.ok || child.refusal.code).toBe('DELEGATION_WIDENS');
        expect(await delegationsOf(helper)).toBe(before);
      });

      it('a pre-rule row carrying constructor answers a refusal at its call, not a TypeError', async () => {
        const old = await preRuleRow(['task', 'constructor'], ['read']);
        const answer = await ask(old, 'constructor', 'read');
        expect(answer.ok).toBe(false);
        expect((await ask(old, 'task', 'read')).ok).toBe(true);
      });
    });
  },
);
