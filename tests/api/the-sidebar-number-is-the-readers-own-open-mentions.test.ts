// SPDX-License-Identifier: AGPL-3.0-only
//
// #4057: `chat.conversations` counts the reader's open mentions in each
// conversation as Notifications holds them: theirs alone, a closed thread's
// until it is shown, and none after they lose the conversation.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { InboxEntry } from '../../packages/core-wire/src/index.ts';
import type { Caller } from '../acceptance/cast.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { createReadMentionWorld, fine, type ReadMentionWorld } from './read-mention-world.ts';

// eslint-disable-next-line max-lines-per-function -- one world, the ticket's cases
describe.skipIf(databaseUrlFromEnvironment() === undefined)('The number beside a chat', () => {
  let w: ReadMentionWorld;

  /** What the sidebar is given, and the open mentions Notifications counts there. */
  const marks = async (who: Caller, id: string) => {
    const view = await w.g.viewOf(who, id);
    const inbox = fine(await w.g.as(who, 'inbox.read')).body['inbox'] as InboxEntry[];
    const counted = inbox.filter(
      (entry) =>
        entry.counted && entry.reason === 'mention' && entry.conversation?.conversationId === id,
    );
    return { unread: view?.unread, mentions: view?.mentions, bell: counted.length };
  };

  beforeAll(async () => {
    w = await createReadMentionWorld('sidebarnumber');
  }, 180_000);
  afterAll(async () => {
    await w?.g.chat.harness.close();
  });

  it('counts mentions of the reader and no other message, and clears when they are shown', async () => {
    const { g, ada, mia, say, atOf, markChat, room } = w;
    const id = await room([ada, mia, g.zed]);
    for (const mentions of [[], [], [g.zed.personId]]) {
      // oxlint-disable-next-line no-await-in-loop -- one message after another
      await say(mia, id, { mentions });
    }
    expect(await marks(ada, id)).toEqual({ unread: 3, mentions: 0, bell: 0 });
    expect(await marks(g.zed, id)).toEqual({ unread: 3, mentions: 1, bell: 1 });
    await say(mia, id, { mentions: [ada.personId] });
    expect(await marks(ada, id)).toEqual({ unread: 4, mentions: 1, bell: 1 });
    const last = await say(mia, id, { mentions: [ada.personId] });
    expect(await marks(ada, id)).toEqual({ unread: 5, mentions: 2, bell: 2 });
    expect((await marks(mia, id)).mentions).toBe(0);
    fine(await markChat(ada, id, await atOf(ada, id, last)));
    expect(await marks(ada, id)).toEqual({ unread: 0, mentions: 0, bell: 0 });
    expect((await marks(g.zed, id)).mentions).toBe(1);
  });

  it('a mention in a closed thread keeps its number until the thread is shown', async () => {
    const { ada, mia, say, atOf, markChat, room } = w;
    const id = await room();
    const root = await say(mia, id);
    const inside = await say(mia, id, { parentId: root, mentions: [ada.personId] });
    const upTo = await atOf(ada, id, inside);
    fine(await markChat(ada, id, upTo));
    expect(await marks(ada, id)).toEqual({ unread: 0, mentions: 1, bell: 1 });
    fine(await markChat(ada, id, upTo, root));
    expect(await marks(ada, id)).toEqual({ unread: 0, mentions: 0, bell: 0 });
  });

  it('is none for one removed, and an earlier mention stays uncounted after a re-join', async () => {
    const { g, mia, tess, say, room } = w;
    const id = await room([mia, g.zed]);
    await say(mia, id, { mentions: [g.zed.personId] });
    expect(await marks(g.zed, id)).toMatchObject({ mentions: 1, bell: 1 });
    fine(await g.as(tess, 'chat.change_members', { conversationId: id, remove: [g.zed.personId] }));
    expect(await marks(g.zed, id)).toMatchObject({ bell: 0 });
    expect((await g.viewOf(g.zed, id))?.mentions ?? 0).toBe(0);
    fine(await g.as(tess, 'chat.change_members', { conversationId: id, add: [g.zed.personId] }));
    expect(await marks(g.zed, id)).toMatchObject({ mentions: 0, bell: 0 });
  });
});
