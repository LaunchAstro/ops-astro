// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: Channel discovery exposes only allowed live metadata and membership windows survive removal, rejoining and authority loss during a rename lock wait.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { createGroupWorld, detailOf, type GroupWorld } from './c71-g-world.ts';
import { writeAcrossChange } from './c71-d-lock-world.ts';

describe.skipIf(databaseUrlFromEnvironment() === undefined)(
  'Channel discovery and membership',
  // eslint-disable-next-line max-lines-per-function -- one isolated world exercises discovery and membership boundaries
  () => {
    let g: GroupWorld;
    beforeAll(async () => {
      g = await createGroupWorld('channel_discovery');
    }, 180_000);
    afterAll(async () => {
      await g?.chat.harness.close();
    });
    async function start(): Promise<string> {
      const reply = await g.as(g.chat.tess, 'chat.start_group', {
        name: `crew-${randomUUID()}`,
        members: [],
        open: true,
      });
      expect(reply.status, reply.text).toBe(200);
      return String(detailOf(reply)['conversationId']);
    }
    it('discovery returns only public channel metadata and drops deleted conversations', async () => {
      const conversationId = await start();
      await g.say(g.chat.tess, 'message must not appear in discovery', conversationId);
      const before = await g.as(g.zed, 'chat.channels');
      const channels = before.body['channels'] as Record<string, unknown>[];
      expect(channels).toHaveLength(1);
      expect(Object.keys(channels[0] ?? {}).toSorted()).toEqual([
        'about',
        'conversationId',
        'joined',
        'memberCount',
        'name',
      ]);
      expect(before.text).not.toContain(g.chat.tess.personId);
      expect(before.text).not.toContain('message must not appear in discovery');
      await g.chat.harness.world.db.admin.execute(
        `update public.records set deleted_at = clock_timestamp(),
         deleted_by_actor_id = $3, trash_batch_id = $4 where business_id = $1 and id = $2`,
        [g.chat.harness.world.alpha, conversationId, g.chat.tess.actorId, randomUUID()],
      );
      expect((await g.as(g.zed, 'chat.channels')).body['channels']).toEqual([]);
      expect((await g.as(g.zed, 'chat.join', { conversationId })).code).toBe('NOT_FOUND');
    });
    it('removal ends a joined channel window and joining again cannot restore it', async () => {
      const conversationId = await start();
      expect((await g.as(g.zed, 'chat.join', { conversationId })).status).toBe(200);
      expect((await g.say(g.chat.tess, 'before removal', conversationId)).status).toBe(200);
      expect(
        (
          await g.as(g.chat.tess, 'chat.change_members', {
            conversationId,
            remove: [g.zed.personId],
          })
        ).status,
      ).toBe(200);
      expect((await g.say(g.chat.tess, 'after removal', conversationId)).status).toBe(200);
      expect(await g.bodiesOf(g.zed, conversationId)).toEqual(['before removal']);
      expect((await g.as(g.zed, 'chat.join', { conversationId })).status).toBe(200);
      expect(await g.bodiesOf(g.zed, conversationId)).toEqual([]);
      expect((await g.say(g.zed, 'after rejoining', conversationId)).status).toBe(200);
      expect(await g.bodiesOf(g.zed, conversationId)).toEqual(['after rejoining']);
    });
    it('a rename waiting for a channel name rechecks the creator staff membership before writing', async () => {
      const conversationId = await start();
      const { world } = g.chat.harness;
      const target = `waiting-${randomUUID()}`;
      const reply = await writeAcrossChange(
        g.chat,
        `chat.channel-name:${world.alpha}:${target}`,
        async () => await g.as(g.chat.tess, 'chat.rename_group', { conversationId, name: target }),
        async () => {
          await world.db.admin.execute(
            `update public.memberships set active = false, ended_at = clock_timestamp()
             where business_id = $1 and person_id = $2`,
            [world.alpha, g.chat.tess.personId],
          );
        },
      );
      expect(reply.body['refused'], reply.text).toBe(true);
      const after = await g.as(g.zed, 'chat.channels');
      expect(after.text).not.toContain(target);
    });
  },
);
