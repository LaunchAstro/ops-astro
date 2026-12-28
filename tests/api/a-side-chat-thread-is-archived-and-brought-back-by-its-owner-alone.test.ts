// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite conformance: a side-chat thread its owner archives leaves the tab row and stays whole at its address, takes no message, title, page or model until unarchived, is archived even once purged, and a repeat is refused naming its state
//
// #2209 part C: a side-chat thread is archived and brought back by its owner.
// `conversation.archive` takes the thread out of the tab row
// (`conversation.list`) and keeps everything else: its address still opens
// it, its messages and wrap-up stay, and `conversation.unarchive` puts it back
// where its last activity places it. While it is archived it takes no new
// message, title, page or model, so a hidden thread never moves. A thread
// whose body was purged can still be archived, since the demo-data removal
// meets threads the sweep has already purged. Asking for the state a thread is
// already in is refused, naming it. Through the real API over a fresh
// database, and the shipped command line. The crossings (another business,
// person, client and an agent) are in `mp-7-11-isolation.test.ts`.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import type { Answer } from './fixture.ts';
import { conversationWorld, detail, started, type ConversationWorld } from './aw-03-fixture.ts';

const serverUrl = databaseUrlFromEnvironment();

const listed = async (
  w: ConversationWorld,
  member: ConversationWorld['owner'],
): Promise<string[]> => {
  const answer = await w.as(member, 'conversation.list', {});
  expect(answer.status).toBe(200);
  const body = answer.body as { readonly conversations: readonly { readonly id: string }[] };
  return body.conversations.map((tab) => tab.id);
};

const conversationOf = (answer: Answer): Record<string, unknown> => {
  expect(answer.status).toBe(200);
  return (answer.body as { readonly conversation: Record<string, unknown> }).conversation;
};

// eslint-disable-next-line max-lines-per-function -- one world, the archive's whole life on it
describe.skipIf(serverUrl === undefined)('side-chat thread archive', () => {
  let w: ConversationWorld;

  const archive = async (conversationId: string): Promise<Answer> =>
    await w.as(w.owner, 'conversation.archive', { conversationId });
  const unarchive = async (conversationId: string): Promise<Answer> =>
    await w.as(w.owner, 'conversation.unarchive', { conversationId });
  const stored = async (conversationId: string): Promise<Record<string, unknown>> => {
    const rows = await w.fixture.db.admin.execute<Record<string, unknown>>(
      `select title, page_address, model_id, last_activity_at, archived_at,
              (select count(*)::int from public.conversation_messages m
                where m.conversation_id = c.id) as messages
         from public.conversations c where id = $1`,
      [conversationId],
    );
    return rows[0] ?? {};
  };

  beforeAll(async () => {
    w = await conversationWorld('c2209_thread_archive');
  }, 180_000);

  afterAll(async () => await w?.drop());

  it('archive takes the thread off the tab row and keeps it whole at its address', async () => {
    const id = await started(w, w.owner, { body: 'archive me', title: 'Old thread' });
    const kept = await started(w, w.owner, { body: 'leave me', title: 'Kept thread' });
    const before = await stored(id);
    expect(detail(await archive(id))).toEqual({ conversationId: id, address: `/agent/${id}` });
    const tabs = await listed(w, w.owner);
    expect(tabs).not.toContain(id);
    expect(tabs).toContain(kept);
    const shown = conversationOf(await w.as(w.owner, 'conversation.read', { conversationId: id }));
    expect(shown['title']).toBe('Old thread');
    expect(typeof shown['archivedAt']).toBe('string');
    expect(
      conversationOf(await w.as(w.owner, 'conversation.read', { conversationId: kept }))[
        'archivedAt'
      ],
    ).toBeNull();
    const after = await stored(id);
    // Archiving is not activity, and nothing of the thread is removed.
    expect({ ...after, archived_at: null }).toEqual({ ...before, archived_at: null });
  });

  it('unarchive puts the thread back on the tab row in its activity order', async () => {
    const id = await started(w, w.owner, { body: 'bring me back' });
    const newer = await started(w, w.owner, { body: 'busier since' });
    // The two activities set apart by an hour, so the row's order is theirs alone.
    // Its start moves back with it: activity never precedes creation
    // (conversations_activity_after_creation).
    await w.fixture.db.admin.execute(
      `update public.conversations
          set created_at = now() - interval '3 hours', last_activity_at = now() - interval '2 hours'
        where id = $1`,
      [id],
    );
    const activity = (await stored(id))['last_activity_at'];
    const order = async (): Promise<readonly [number, number]> => {
      const tabs = await listed(w, w.owner);
      return [tabs.indexOf(newer), tabs.indexOf(id)];
    };
    const [newerAt, idAt] = await order();
    expect(newerAt).toBeLessThan(idAt);
    await archive(id);
    expect(await listed(w, w.owner)).not.toContain(id);
    expect(detail(await unarchive(id))).toEqual({ conversationId: id, address: `/agent/${id}` });
    // Back where its own activity places it: after the busier thread, not on top as new.
    expect(await order()).toEqual([newerAt, idAt]);
    expect((await stored(id))['last_activity_at']).toEqual(activity);
    // And the busier one, archived and brought back, returns ahead of it.
    await archive(newer);
    expect(detail(await unarchive(newer))['conversationId']).toBe(newer);
    expect(await order()).toEqual([newerAt, idAt]);
    expect((await stored(id))['archived_at']).toBeNull();
    const shown = conversationOf(await w.as(w.owner, 'conversation.read', { conversationId: id }));
    expect(shown['archivedAt']).toBeNull();
  });

  it('an archived thread takes no message, title, page or model until it is brought back', async () => {
    const id = await started(w, w.owner, { body: 'hidden', title: 'Hidden' });
    await archive(id);
    const before = await stored(id);
    const writes: readonly [string, Record<string, unknown>][] = [
      ['conversation.message', { body: 'into the archive' }],
      ['conversation.rename', { title: 'Renamed while hidden' }],
      ['conversation.set_scope', { page: { address: '/settings/general', shows: 'Settings' } }],
      ['conversation.set_model', { model: null }],
    ];
    for (const [name, body] of writes) {
      // eslint-disable-next-line no-await-in-loop -- one refusal at a time
      const answer = await w.as(w.owner, name, { conversationId: id, ...body });
      expect(answer.status, name).toBeGreaterThanOrEqual(400);
      expect(answer.body['code'], name).toBe('TRANSITION_NOT_PERMITTED');
      expect(JSON.stringify(answer.body), name).toContain('archived');
    }
    expect(await stored(id)).toEqual(before);
    await unarchive(id);
    const again = await w.as(w.owner, 'conversation.message', { conversationId: id, body: 'back' });
    expect(again.status).toBe(200);
  });

  it('asking for the state a thread is already in is refused, naming it, and changes nothing', async () => {
    const id = await started(w, w.owner, { body: 'twice' });
    const shown = await unarchive(id);
    expect(shown.status).toBeGreaterThanOrEqual(400);
    expect(shown.body['code']).toBe('TRANSITION_NOT_PERMITTED');
    expect(JSON.stringify(shown.body)).toContain('not archived');
    await archive(id);
    const archivedAt = (await stored(id))['archived_at'];
    const twice = await archive(id);
    expect(twice.status).toBeGreaterThanOrEqual(400);
    expect(twice.body['code']).toBe('TRANSITION_NOT_PERMITTED');
    expect(JSON.stringify(twice.body)).toContain('already archived');
    expect((await stored(id))['archived_at']).toEqual(archivedAt);
  });

  it('a thread whose body was purged is archived and brought back all the same', async () => {
    const id = await started(w, w.owner, { body: 'purged before the removal' });
    await w.fixture.db.admin.execute(
      `update public.conversations set body_purged_at = now(), purge_operation_id = $2
        where id = $1`,
      [id, randomUUID()],
    );
    expect(detail(await archive(id))['conversationId']).toBe(id);
    expect(await listed(w, w.owner)).not.toContain(id);
    expect(detail(await unarchive(id))['conversationId']).toBe(id);
    expect(await listed(w, w.owner)).toContain(id);
  });

  it('each archive and unarchive writes its one audit event, and the command line reaches both', async () => {
    const id = await started(w, w.owner, { body: 'by the command line' });
    const count = async (command: string): Promise<number> =>
      await w.count(`select count(*) as n from public.audit_events where command = $1`, [command]);
    const [archived, unarchived] = [
      await count('conversation.archive'),
      await count('conversation.unarchive'),
    ];
    expect((await w.cli(w.owner, 'conversation.archive', { conversationId: id })).status).toBe(200);
    expect(await listed(w, w.owner)).not.toContain(id);
    expect((await w.cli(w.owner, 'conversation.unarchive', { conversationId: id })).status).toBe(
      200,
    );
    expect(await listed(w, w.owner)).toContain(id);
    expect(await count('conversation.archive')).toBe(archived + 1);
    expect(await count('conversation.unarchive')).toBe(unarchived + 1);
  });
});
