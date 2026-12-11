// SPDX-License-Identifier: AGPL-3.0-only
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bearer, call, personPath, type Answer } from '../acceptance/world.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { createGroupWorld, detailOf, type GroupWorld, type Who } from './c71-g-world.ts';
import { enrolCaller } from '../acceptance/cast.ts';
import { CHAT, writeAcrossChange } from './c71-d-lock-world.ts';

// eslint-disable-next-line max-lines-per-function -- one isolated world exercises the channel lifecycle
describe.skipIf(databaseUrlFromEnvironment() === undefined)('Open team channels', () => {
  let g: GroupWorld;
  beforeAll(async () => {
    g = await createGroupWorld('open_channels');
  }, 180_000);
  afterAll(async () => {
    await g?.chat.harness.close();
  });

  async function channel(name = `crew-${randomUUID()}`): Promise<string> {
    const answer = await g.as(g.chat.tess, 'chat.start_group', { name, members: [], open: true });
    expect(answer.status, answer.text).toBe(200);
    return String(detailOf(answer)['conversationId']);
  }

  async function channels(who: Who, business = 'alpha'): Promise<Answer> {
    return await call(
      g.chat.harness.world.api,
      personPath(business, '/chat/channels'),
      {},
      bearer(who.token),
    );
  }

  async function join(who: Who, conversationId: string, business = 'alpha'): Promise<Answer> {
    return await call(
      g.chat.harness.world.api,
      personPath(business, '/chat/join'),
      { operationId: randomUUID(), conversationId },
      bearer(who.token),
    );
  }

  it('a channel mention names its channel in the recipient inbox', async () => {
    const name = `mention-${randomUUID()}`;
    const conversationId = await channel(name);
    expect((await join(g.zed, conversationId)).status).toBe(200);
    const sent = await g.as(g.chat.tess, 'chat.send_group', {
      conversationId,
      body: 'Please take a look',
      mentions: [g.zed.personId],
    });
    expect(sent.status, sent.text).toBe(200);
    const inbox = await g.as(g.zed, 'inbox.read');
    expect(inbox.status, inbox.text).toBe(200);
    expect(inbox.body['inbox']).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          reason: 'mention',
          subjectRecordId: conversationId,
          conversation: { conversationId, kind: 'channel', name },
        }),
      ]),
    );
  });

  it('staff discover channel metadata before joining, then read and post only from their join window', async () => {
    const conversationId = await channel();
    expect((await g.say(g.chat.tess, 'before joining', conversationId)).status).toBe(200);
    const before = await channels(g.zed);
    expect(before.status, before.text).toBe(200);
    expect(before.body['channels']).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ conversationId, memberCount: 1, joined: false }),
      ]),
    );
    expect(before.text).not.toContain('before joining');
    expect(await g.viewOf(g.zed, conversationId)).toBeUndefined();
    expect((await g.as(g.zed, 'chat.messages', { conversationId })).code).toBe('NOT_FOUND');
    expect((await g.say(g.zed, 'not a member', conversationId)).code).toBe('NOT_FOUND');
    const joined = await join(g.zed, conversationId);
    expect(joined.status, joined.text).toBe(200);
    expect(await g.bodiesOf(g.zed, conversationId)).toEqual([]);
    expect((await g.say(g.zed, 'after joining', conversationId)).status).toBe(200);
    expect(await g.bodiesOf(g.zed, conversationId)).toEqual(['after joining']);
    const view = await g.viewOf(g.zed, conversationId);
    expect((await join(g.zed, conversationId)).status).toBe(200);
    expect(await g.viewOf(g.zed, conversationId)).toEqual(view);
    expect((await channels(g.zed)).body['channels']).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ conversationId, memberCount: 2, joined: true }),
      ]),
    );
  });

  it('another business and clients cannot discover or join a channel, and private conversations cannot be joined', async () => {
    const conversationId = await channel('private-boundary-canary');
    const { world, clients } = g.chat.harness;
    const foreign = await channels(world.bea, 'bravo');
    expect(foreign.status, foreign.text).toBe(200);
    expect(foreign.text).not.toContain(conversationId);
    expect(foreign.text).not.toContain('private-boundary-canary');
    const foreignJoin = await join(world.bea, conversationId, 'bravo');
    const missingJoin = await join(world.bea, randomUUID(), 'bravo');
    expect(foreignJoin.code).toBe('NOT_FOUND');
    expect(foreignJoin.status).toBe(missingJoin.status);
    expect(foreignJoin.text).toBe(missingJoin.text);
    const client = clients.find((one) => one.businessKey === 'alpha');
    expect(client).toBeDefined();
    const external = { token: String(client?.token) };
    for (const answer of [await channels(external), await join(external, conversationId)]) {
      expect(answer.body['refused']).toBe(true);
      expect(answer.text).not.toContain('private-boundary-canary');
    }
    expect((await join(g.zed, g.conversationId)).code).toBe('NOT_FOUND');
    const direct = await g.chat.send(world.ada, world.mia, 'direct canary');
    expect(direct.status, direct.text).toBe(200);
    expect((await join(g.zed, String(detailOf(direct)['conversationId']))).code).toBe('NOT_FOUND');
    const listed = await channels(g.zed);
    expect(listed.text).not.toContain(g.groupName);
    expect(listed.text).not.toContain('direct canary');
  });

  it('agents and staff without chat permission cannot discover or join', async () => {
    const conversationId = await channel();
    const credential = await g.chat.agentCredential();
    for (const asked of [undefined, credential]) {
      for (const [name, body] of [
        ['chat.channels', {}],
        ['chat.join', { conversationId }],
      ] as const) {
        // eslint-disable-next-line no-await-in-loop -- distinct credentials exercise both agent doors in order
        const answer = await g.asAgent(name, body, asked);
        expect(answer.body['refused'], answer.text).toBe(true);
        expect(answer.text).not.toContain(conversationId);
      }
    }
    const { world } = g.chat.harness;
    const outsider = await enrolCaller(world.db, world.alpha, 'alpha', 'no-chat', {
      membership: true,
      actions: [],
      collections: [],
    });
    expect((await channels(outsider)).body['refused']).toBe(true);
    expect((await join(outsider, conversationId)).body['refused']).toBe(true);
  });

  it('leaving and rejoining starts a fresh window without restoring earlier messages', async () => {
    const id = await channel();
    expect((await join(g.zed, id)).status).toBe(200);
    expect((await g.say(g.zed, 'old window', id)).status).toBe(200);
    expect((await g.as(g.zed, 'chat.leave', { conversationId: id })).status).toBe(200);
    expect((await g.say(g.chat.tess, 'while away', id)).status).toBe(200);
    expect((await join(g.zed, id)).status).toBe(200);
    expect(await g.bodiesOf(g.zed, id)).toEqual([]);
    expect((await g.say(g.chat.tess, 'new window', id)).status).toBe(200);
    expect(await g.bodiesOf(g.zed, id)).toEqual(['new window']);
  });

  it('a join waiting on the conversation lock rechecks a revoked grant before adding the caller', async () => {
    const conversationId = await channel();
    const { world } = g.chat.harness;
    const who = await enrolCaller(world.db, world.alpha, 'alpha', 'late-joiner', CHAT);
    const answer = await writeAcrossChange(
      g.chat,
      `chat.conversation:${world.alpha}:${conversationId}`,
      async () => await join(who, conversationId),
      async () => {
        const changed = await world.db.admin.execute(
          `update public.grants set revoked_at = greatest(now(), granted_at)
           where business_id = $1 and subject_id = $2 and collection = 'chat'
             and action = 'comment' and revoked_at is null returning id`,
          [world.alpha, who.personId],
        );
        expect(changed).toHaveLength(1);
      },
    );
    expect(answer.code, answer.text).toBe('SCOPE_NOT_GRANTED');
    const rows = await world.db.admin.execute(
      `select 1 from public.team_conversation_members where business_id = $1
       and conversation_id = $2 and person_id = $3`,
      [world.alpha, conversationId, who.personId],
    );
    expect(rows).toHaveLength(0);
  });

  it('channel names are normalised and unique, including concurrent creates and renames', async () => {
    const name = `name-${randomUUID()}`;
    const creates = await Promise.all(
      [name, name.toUpperCase()].map(
        async (one) =>
          await g.as(g.chat.tess, 'chat.start_group', { name: one, members: [], open: true }),
      ),
    );
    expect(creates.filter((one) => one.status === 200)).toHaveLength(1);
    expect(creates.filter((one) => one.body['refused'] === true)).toHaveLength(1);
    const first = await channel();
    const second = await channel();
    const target = `rename-${randomUUID()}`;
    const renamed = await Promise.all(
      [first, second].map(
        async (conversationId) =>
          await g.as(g.chat.tess, 'chat.rename_group', { conversationId, name: target }),
      ),
    );
    expect(renamed.filter((one) => one.status === 200)).toHaveLength(1);
    expect(renamed.filter((one) => one.body['refused'] === true)).toHaveLength(1);
    const invalid = await g.as(g.chat.tess, 'chat.start_group', {
      name: 'not a channel!',
      members: [],
      open: true,
    });
    expect(invalid.code).toBe('FIELD_VALUE_INVALID');
  });

  it('the creator edits a plain description and ordinary members cannot change it', async () => {
    const conversationId = await channel();
    const view = await g.viewOf(g.chat.tess, conversationId);
    expect(view).toMatchObject({ creatorId: g.chat.tess.personId, createdAt: expect.any(String) });
    const changed = await g.as(g.chat.tess, 'chat.rename_group', {
      conversationId,
      about: 'Launch planning',
    });
    expect(changed.status, changed.text).toBe(200);
    expect(await g.viewOf(g.chat.tess, conversationId)).toMatchObject({ about: 'Launch planning' });
    expect((await join(g.zed, conversationId)).status).toBe(200);
    const refused = await g.as(g.zed, 'chat.rename_group', {
      conversationId,
      about: 'taken over',
    });
    expect(refused.code).toBe('SCOPE_NOT_GRANTED');
    expect(await g.viewOf(g.zed, conversationId)).toMatchObject({ about: 'Launch planning' });
    expect((await channels(g.zed)).body['channels']).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ conversationId, about: 'Launch planning' }),
      ]),
    );
    const renamed = await g.as(g.chat.tess, 'chat.rename_group', {
      conversationId,
      name: `renamed-${randomUUID()}`,
    });
    expect(renamed.status, renamed.text).toBe(200);
    const before = await g.viewOf(g.chat.tess, conversationId);
    expect(
      (
        await g.as(g.chat.tess, 'chat.rename_group', {
          conversationId,
          about: 'After the rename',
        })
      ).status,
    ).toBe(200);
    expect(await g.viewOf(g.chat.tess, conversationId)).toMatchObject({
      name: before?.name,
      about: 'After the rename',
    });
  });

  it('private group names do not reserve or disclose channel names', async () => {
    const name = `private-${randomUUID()}`;
    const { world } = g.chat.harness;
    expect(
      (await g.start(g.chat.tess, [world.ada.personId, world.mia.personId], name)).status,
    ).toBe(200);
    const id = await channel(name);
    expect((await g.viewOf(g.chat.tess, id))?.name).toBe(name);
    const otherName = `other-private-${randomUUID()}`;
    expect(
      (await g.start(g.chat.tess, [world.ada.personId, world.mia.personId], otherName)).status,
    ).toBe(200);
    expect(
      (await g.as(g.chat.tess, 'chat.rename_group', { conversationId: id, name: otherName }))
        .status,
    ).toBe(200);
  });

  it('a create racing a rename to the same channel name has exactly one winner', async () => {
    const id = await channel();
    const name = `race-${randomUUID()}`;
    const answers = await Promise.all([
      g.as(g.chat.tess, 'chat.start_group', { name, members: [], open: true }),
      g.as(g.chat.tess, 'chat.rename_group', { conversationId: id, name }),
    ]);
    expect(answers.filter((one) => one.status === 200)).toHaveLength(1);
    expect(answers.filter((one) => one.code === 'FIELD_VALUE_INVALID')).toHaveLength(1);
  });

  it('description permissions, validation, departed metadata and audit text retain the existing privacy boundary', async () => {
    const id = await channel();
    const { world } = g.chat.harness;
    const about = `description-canary-${randomUUID()}`;
    expect((await g.as(world.ada, 'chat.rename_group', { conversationId: id, about })).status).toBe(
      200,
    );
    expect(
      (await g.as(g.zed, 'chat.rename_group', { conversationId: id, about: 'outsider' })).code,
    ).toBe('NOT_FOUND');
    const invalid = await Promise.all(
      ['x'.repeat(2001), 'nul\u0000text'].map(
        async (value) =>
          await g.as(g.chat.tess, 'chat.rename_group', { conversationId: id, about: value }),
      ),
    );
    expect(invalid.map((answer) => answer.code)).toEqual([
      'FIELD_VALUE_INVALID',
      'FIELD_VALUE_INVALID',
    ]);
    const events = await g.auditOf('chat.rename_group');
    expect(events.every((event) => !event.t.includes(about))).toBe(true);
    expect((await g.as(g.chat.tess, 'chat.leave', { conversationId: id })).status).toBe(200);
    expect(await g.viewOf(g.chat.tess, id)).toMatchObject({
      about: null,
      creatorId: null,
      createdAt: null,
    });
  });
});
