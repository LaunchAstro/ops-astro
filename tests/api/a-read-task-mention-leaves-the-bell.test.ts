// SPDX-License-Identifier: AGPL-3.0-only
//
// #4055: a task's mentions close when its reader's own `task.mark_read` says
// their messages were shown, and by nothing else.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sendInboxEmail } from '../../packages/core-custody/src/index.ts';
import type { Caller } from '../acceptance/cast.ts';
import { enrolExternal } from '../acceptance/world.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { MAIL } from '../broker/email-world.ts';
import { mailProbe } from './c71-mail-probe.ts';
import { createReadMentionWorld, fine, type ReadMentionWorld } from './read-mention-world.ts';

// eslint-disable-next-line max-lines-per-function -- one world, the ticket's cases
describe.skipIf(databaseUrlFromEnvironment() === undefined)('A read mention on a task', () => {
  let w: ReadMentionWorld;

  beforeAll(async () => {
    w = await createReadMentionWorld('readtaskmention');
  }, 180_000);
  afterAll(async () => {
    await w?.g.chat.harness.close();
  });

  it('a task’s mentions close up to the newest shown, in the audience shown', async () => {
    const { g, ada, mia, stored, comment, postedAt } = w;
    const { id } = await g.chat.harness.freshTask('read up to here');
    const early = await comment(mia, id, { mentions: [ada.personId] });
    const client = await comment(mia, id, {
      audience: 'client',
      commentType: 'client',
      mentions: [ada.personId],
    });
    const shown = await comment(mia, id);
    const late = await comment(mia, id, { mentions: [ada.personId] });
    const upTo = await postedAt(id, shown);
    fine(await g.as(ada, 'task.mark_read', { recordId: id, upTo, audience: 'internal' }));
    expect(await Promise.all([early, client, late].map((one) => stored(ada, one)))).toEqual([
      'cleared',
      'open',
      'open',
    ]);
    fine(await g.as(ada, 'task.mark_read', { recordId: id, upTo }));
    expect([await stored(ada, client), await stored(ada, late)]).toEqual(['cleared', 'open']);
  });

  it('task.mark_read is staff’s alone, on a task they can read, and never says whether one exists', async () => {
    const { g, ada, mia, stored, revisionOf, comment, postedAt } = w;
    const { world } = g.chat.harness;
    const { id } = await g.chat.harness.freshTask('not for everyone');
    const said = await comment(mia, id, { mentions: [ada.personId] });
    const upTo = await postedAt(id, said);
    const mark = async (who: Caller, recordId: string, business = 'alpha') =>
      await g.as(who, 'task.mark_read', { recordId, upTo }, business);
    const unknown = await mark(g.zed, randomUUID());
    expect(unknown.code).toBe('NOT_FOUND');
    const answers = [
      await mark(g.zed, id),
      await mark(world.bea, id, 'bravo'),
      await mark(ada, g.conversationId),
      await mark(ada, said),
    ];
    for (const answer of answers) {
      expect([answer.status, answer.body['code'], answer.body['fixes']]).toEqual([
        unknown.status,
        unknown.body['code'],
        unknown.body['fixes'],
      ]);
    }
    // Another business's task and a made-up one, to the byte.
    const [foreign, fabricated, malformed] = [
      await mark(ada, g.chat.harness.bravoRecordId),
      await mark(ada, randomUUID()),
      await mark(ada, 'no-identifier'),
    ];
    expect([foreign.status, foreign.text]).toEqual([fabricated.status, fabricated.text]);
    expect([malformed.status, malformed.text]).toEqual([fabricated.status, fabricated.text]);
    expect(foreign.code).toBe('NOT_FOUND');
    expect((await g.asAgent('task.mark_read', { recordId: id, upTo })).body['refused']).toBe(true);
    // Another reader's own mark moves only their own.
    fine(await mark(mia, id));
    expect(await stored(ada, said)).toBe('open');
    fine(await g.as(ada, 'task.trash', { recordId: id, expectedRevision: await revisionOf(id) }));
    expect((await mark(ada, id)).code).toBe('NOT_FOUND');
    for (const body of [{ upTo: 'then' }, { upTo, audience: 'everyone' }]) {
      // oxlint-disable-next-line no-await-in-loop -- one refusal at a time
      expect((await g.as(ada, 'task.mark_read', { recordId: id, ...body })).code).toBe(
        'FIELD_VALUE_INVALID',
      );
    }
  });

  it('task.mark_read that names no task is told which field is missing', async () => {
    const { g, ada } = w;
    const { world } = g.chat.harness;
    const { id } = await g.chat.harness.freshTask('left out');
    const upTo = new Date().toISOString();
    for (const body of [{ upTo }, { upTo, recordId: null }, { upTo, recordId: 7 }]) {
      // oxlint-disable-next-line no-await-in-loop -- one refusal at a time
      const unnamed = await g.as(ada, 'task.mark_read', body);
      expect([unnamed.status, unnamed.code, unnamed.body['names']]).toEqual([
        422,
        'FIELD_VALUE_INVALID',
        ['recordId'],
      ]);
    }
    // Somebody outside the staff is answered the same, whatever the body names.
    const outside = await enrolExternal(world);
    const [named, nameless] = [
      await g.as(outside, 'task.mark_read', { recordId: id, upTo }),
      await g.as(outside, 'task.mark_read', { upTo }),
    ];
    expect(named.body['refused']).toBe(true);
    expect([nameless.status, nameless.text]).toEqual([named.status, named.text]);
  });

  it('deleting a message withdraws the mentions it raised', async () => {
    const { g, ada, mia, owed, stored, revisionOf, comment } = w;
    const { id } = await g.chat.harness.freshTask('taken back');
    const said = await comment(mia, id, { mentions: [ada.personId] });
    const kept = await comment(mia, id, { mentions: [ada.personId] });
    const before = await owed(ada);
    fine(
      await g.as(mia, 'task.delete_comment', {
        recordId: id,
        expectedRevision: await revisionOf(id),
        commentId: said,
      }),
    );
    expect([await stored(ada, said), await stored(ada, kept)]).toEqual(['withdrawn', 'open']);
    expect(await owed(ada)).toBe(before - 1);
  });

  it('two tabs marking at once both succeed and close it once', async () => {
    const { g, ada, mia, entryOf, stored, comment, postedAt } = w;
    const { id } = await g.chat.harness.freshTask('two tabs');
    const said = [
      await comment(mia, id, { mentions: [ada.personId] }),
      await comment(mia, id, { mentions: [ada.personId] }),
    ];
    const upTo = await postedAt(id, String(said[1]));
    const items = await Promise.all(said.map((one) => entryOf(ada, one)));
    const answers = await Promise.all([
      g.as(ada, 'task.mark_read', { recordId: id, upTo }),
      g.as(ada, 'inbox.mark_read', { itemIds: items.map((one) => one?.id).toReversed() }),
      g.as(ada, 'inbox.seen', { itemId: items[1]?.id }),
      g.as(ada, 'task.mark_read', { recordId: id, upTo }),
    ]);
    expect(answers.map((one) => one.status)).toEqual([200, 200, 200, 200]);
    expect([await stored(ada, String(said[0])), await stored(ada, String(said[1]))]).toEqual([
      'cleared',
      'cleared',
    ]);
  });

  it('a closed entry is not emailed', async () => {
    const { g, ada, mia, entryOf, comment, postedAt } = w;
    const { world } = g.chat.harness;
    const { id } = await g.chat.harness.freshTask('no mail once read');
    const said = await comment(mia, id, { mentions: [ada.personId] });
    const item = String((await entryOf(ada, said))?.id);
    fine(await g.as(ada, 'task.mark_read', { recordId: id, upTo: await postedAt(id, said) }));
    const { broker, dispatched } = mailProbe();
    expect(await sendInboxEmail(world.db.app, world.alpha, item, broker, MAIL)).toEqual({
      ok: false,
      code: 'ITEM_NOT_OPEN',
    });
    expect(dispatched).toEqual([]);
  });
});
