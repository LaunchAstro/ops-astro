// SPDX-License-Identifier: AGPL-3.0-only
//
// #4061, over the real HTTP routes: a mention added by editing a task's message
// tells the person once, one removed before it is read is taken back, and one who
// cannot read the message is refused as in a new one.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Caller } from '../acceptance/cast.ts';
import type { Answer } from '../acceptance/world.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import {
  createReadMentionWorld,
  fine,
  grantOn,
  type ReadMentionWorld,
} from './read-mention-world.ts';

// eslint-disable-next-line max-lines-per-function -- one world, the ticket's cases
describe.skipIf(databaseUrlFromEnvironment() === undefined)('A mention in an edit', () => {
  let w: ReadMentionWorld;

  /** Mia edits her message, naming `mentions` when given. */
  const edit = async (
    recordId: string,
    commentId: string,
    body: string,
    mentions?: readonly Caller[],
  ): Promise<Answer> =>
    await w.g.as(w.mia, 'task.edit_comment', {
      recordId,
      expectedRevision: await w.revisionOf(recordId),
      commentId,
      body,
      ...(mentions === undefined ? {} : { mentions: mentions.map((who) => who.personId) }),
    });
  /** Every entry `who` ever had about this message, oldest first, as stored. */
  const entries = async (who: Caller, commentId: string): Promise<readonly string[]> =>
    (
      (await w.execute(
        `select reason || ' ' || work_state as entry from public.inbox_items
          where fact_id = $1 and recipient_person_id = $2 order by raised_at, reason`,
        [commentId, who.personId],
      )) as { readonly entry: string }[]
    ).map((row) => row.entry);
  const words = async (commentId: string): Promise<string | undefined> =>
    (
      (await w.execute(`select data ->> 'body' as body from public.records where id = $1`, [
        commentId,
      ])) as { readonly body: string }[]
    )[0]?.body;
  const nameOf = async (who: Caller): Promise<string> =>
    String(
      (
        (await w.execute('select display_name as name from public.people where id = $1', [
          who.personId,
        ])) as { readonly name: string }[]
      )[0]?.name,
    );
  const task = async (): Promise<string> =>
    (await w.g.chat.harness.freshTask(`edited ${randomUUID().slice(0, 8)}`)).id;

  beforeAll(async () => {
    w = await createReadMentionWorld('editmention');
  }, 180_000);
  afterAll(async () => {
    await w?.g.chat.harness.close();
  });

  it('tells the person added once, and not again, read or not', async () => {
    const { g, ada, mia, comment, owed, entryOf } = w;
    const id = await task();
    const said = await comment(mia, id);
    const before = await owed(ada);
    expect(await entries(ada, said)).toEqual([]);

    fine(await edit(id, said, 'I forgot you', [ada]));
    expect(await entries(ada, said)).toEqual(['mention open']);
    expect(await owed(ada)).toBe(before + 1);
    expect((await entryOf(ada, said))?.reason).toBe('mention');

    fine(await edit(id, said, 'I forgot you, twice', [ada]));
    expect(await entries(ada, said)).toEqual(['mention open']);

    const itemId = (await entryOf(ada, said))?.id;
    fine(await g.as(ada, 'inbox.seen', { itemId }));
    fine(await edit(id, said, 'and once more', [ada]));
    expect(await entries(ada, said)).toEqual(['mention cleared']);
    expect(await owed(ada)).toBe(before);
    // The author naming themselves is told nothing, as in a new message.
    fine(await edit(id, said, 'me too', [mia]));
    expect(await entries(mia, said)).toEqual([]);
  });

  it('takes an unread mention back when the words drop it, and never a read one', async () => {
    const { g, ada, mia, comment, owed, entryOf } = w;
    const id = await task();
    const name = await nameOf(ada);
    const mentions = [ada.personId];
    const before = await owed(ada);
    const said = await comment(mia, id, { body: `look, @${name}`, mentions });

    // Her name still stands in the words: the edit chose nobody, and she keeps her entry.
    fine(await edit(id, said, `look here, @${name}`, []));
    expect(await entries(ada, said)).toEqual(['mention open']);
    // An edit that says nothing of mentions moves nobody's.
    fine(await edit(id, said, 'look'));
    expect(await entries(ada, said)).toEqual(['mention open']);

    fine(await edit(id, said, 'never mind', []));
    expect(await entries(ada, said)).toEqual(['mention withdrawn']);
    expect(await owed(ada)).toBe(before);
    // Named again, she holds nothing about it, so she is told.
    fine(await edit(id, said, `after all, @${name}`, [ada]));
    expect((await entries(ada, said)).toSorted()).toEqual(['mention open', 'mention withdrawn']);

    const read = await comment(mia, id, { body: `and @${name}`, mentions });
    fine(await g.as(ada, 'inbox.seen', { itemId: (await entryOf(ada, read))?.id }));
    fine(await edit(id, read, 'and nobody', []));
    expect(await entries(ada, read)).toEqual(['mention cleared']);
  });

  it('refuses one who cannot read it as a new message does, and changes no word', async () => {
    const { g, mia, comment } = w;
    const id = await task();
    const said = await comment(mia, id, { body: 'as it was' });
    const asNew = await g.as(mia, 'task.comment', {
      recordId: id,
      expectedRevision: await w.revisionOf(id),
      body: 'a new one',
      audience: 'internal',
      mentions: [g.zed.personId],
    });
    const refused = await edit(id, said, 'with Zed', [g.zed]);
    expect(refused.code).toBe('MENTION_NOT_READABLE');
    expect(refused.status).toBe(asNew.status);
    expect(refused.body).toEqual(asNew.body);
    expect(await words(said)).toBe('as it was');
    expect(await entries(g.zed, said)).toEqual([]);
  });

  it('mends a typo though one mentioned before can no longer read it', async () => {
    const { g, mia, comment } = w;
    const id = await task();
    const grants = await grantOn(w, g.zed, id);
    const said = await comment(mia, id, { mentions: [g.zed.personId] });
    for (const grantId of grants) {
      // oxlint-disable-next-line no-await-in-loop -- one grant at a time
      fine(await g.as(w.ada, 'access.revoke', { grantId }));
    }
    fine(await edit(id, said, 'mended', [g.zed]));
    expect(await words(said)).toBe('mended');
    expect(await entries(g.zed, said)).toEqual(['mention open']);
    expect(await w.entryOf(g.zed, said)).toBeUndefined();
  });

  it('gives a follower of the thread the mention in place of the reply', async () => {
    const { ada, mia, comment, owed } = w;
    const id = await task();
    const parentId = await comment(ada, id);
    const before = await owed(ada);
    const said = await comment(mia, id, { parentId });
    expect(await entries(ada, said)).toEqual(['reply open']);
    fine(await edit(id, said, 'you above all', [ada]));
    expect((await entries(ada, said)).toSorted()).toEqual(['mention open', 'reply withdrawn']);
    expect(await owed(ada)).toBe(before + 1);
  });

  it('refuses a list that is none, before anything is read', async () => {
    const id = await task();
    const said = await w.comment(w.mia, id, { body: 'kept' });
    const answer = await w.g.as(w.mia, 'task.edit_comment', {
      recordId: id,
      expectedRevision: await w.revisionOf(id),
      commentId: said,
      body: 'lost',
      mentions: 'everybody',
    });
    expect(answer.code).toBe('FIELD_VALUE_INVALID');
    expect(await words(said)).toBe('kept');
  });
});
