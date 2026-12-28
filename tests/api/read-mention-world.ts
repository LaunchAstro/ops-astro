// SPDX-License-Identifier: AGPL-3.0-only
//
// The world of #4055's suites, over the real HTTP routes. Ada reads, Mia writes,
// Zed is staff outside the conversation. Zed and Tess hold no business-wide task
// read; Tess's own mentions stand in for such a reader's.

import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import type { ChatMessageView, InboxEntry } from '../../packages/core-wire/src/index.ts';
import type { Caller } from '../acceptance/cast.ts';
import type { Answer } from '../acceptance/world.ts';
import { grantTo, type Member } from '../commands/fixture.ts';
import { createGroupWorld, detailOf, type GroupWorld } from './c71-g-world.ts';

type Message = Pick<ChatMessageView, 'id' | 'at' | 'parentId'>;
interface TaskComment {
  readonly id: string;
  readonly posted_at: string;
}

/** The answer, which must have been taken. */
export const fine = (answer: Answer): Answer => {
  expect(answer.status, answer.text).toBe(200);
  return answer;
};

/** What the bell says, by the entry's message. */
interface Bell {
  readonly execute: (sql: string, values: unknown[]) => Promise<readonly object[]>;
  readonly entryOf: (who: Caller, messageId: string) => Promise<InboxEntry | undefined>;
  readonly owed: (who: Caller) => Promise<number>;
  /** The entry as stored, whoever may be shown it. */
  readonly stored: (who: Caller, messageId: string) => Promise<string | undefined>;
}

interface Chat {
  readonly say: (
    who: Caller,
    conversationId: string,
    more?: { readonly mentions?: readonly Caller['personId'][]; readonly parentId?: string },
  ) => Promise<string>;
  readonly atOf: (who: Caller, conversationId: string, id: string) => Promise<string>;
  readonly markChat: (
    who: Caller,
    conversationId: string,
    upTo: string,
    threadId?: string,
  ) => Promise<Answer>;
  readonly room: (members?: readonly Caller[]) => Promise<string>;
}

interface Tasks {
  readonly revisionOf: (id: string) => Promise<number>;
  readonly comment: (
    who: Caller,
    recordId: string,
    more?: Readonly<Record<string, unknown>>,
  ) => Promise<string>;
  readonly postedAt: (recordId: string, id: string) => Promise<string>;
}

export interface ReadMentionWorld extends Bell, Chat, Tasks {
  readonly g: GroupWorld;
  readonly ada: Caller;
  readonly mia: Caller;
  readonly tess: Caller;
}

function bellOf(g: GroupWorld): Bell {
  const execute = async (sql: string, values: unknown[]): Promise<readonly object[]> =>
    await g.chat.harness.world.db.admin.execute(sql, values);
  const entryOf = async (who: Caller, messageId: string): Promise<InboxEntry | undefined> =>
    (fine(await g.as(who, 'inbox.read')).body['inbox'] as InboxEntry[]).find(
      (entry) => entry.factId === messageId,
    );
  const owed = async (who: Caller): Promise<number> =>
    Number(fine(await g.as(who, 'inbox.count')).body['owed']);
  const stored = async (who: Caller, messageId: string): Promise<string | undefined> =>
    (
      (await execute(
        'select work_state from public.inbox_items where fact_id = $1 and recipient_person_id = $2',
        [messageId, who.personId],
      )) as { readonly work_state: string }[]
    )[0]?.work_state;
  return { execute, entryOf, owed, stored };
}

function chatOf(g: GroupWorld): Chat {
  const { world } = g.chat.harness;
  const say = async (
    who: Caller,
    conversationId: string,
    more: { readonly mentions?: readonly Caller['personId'][]; readonly parentId?: string } = {},
  ): Promise<string> =>
    String(
      detailOf(
        fine(
          await g.as(who, 'chat.send_group', {
            conversationId,
            body: `m ${randomUUID()}`,
            ...more,
          }),
        ),
      )['commentId'],
    );
  const messages = async (who: Caller, conversationId: string): Promise<readonly Message[]> =>
    fine(await g.as(who, 'chat.messages', { conversationId })).body['messages'] as Message[];
  const atOf = async (who: Caller, conversationId: string, id: string): Promise<string> => {
    const at = (await messages(who, conversationId)).find((message) => message.id === id)?.at;
    if (at === undefined) throw new Error('that message is not shown');
    return at;
  };
  const markChat = async (
    who: Caller,
    conversationId: string,
    upTo: string,
    threadId?: string,
  ): Promise<Answer> =>
    await g.as(who, 'chat.mark_read', {
      conversationId,
      upTo,
      ...(threadId === undefined ? {} : { threadId }),
    });
  const room = async (members: readonly Caller[] = [world.ada, world.mia]): Promise<string> =>
    String(
      detailOf(
        fine(
          await g.start(
            g.chat.tess,
            members.map((one) => one.personId),
            `r-${randomUUID().slice(0, 8)}`,
          ),
        ),
      )['conversationId'],
    );
  return { say, atOf, markChat, room };
}

function tasksOf(g: GroupWorld, { execute }: Bell): Tasks {
  const { world } = g.chat.harness;
  const revisionOf = async (id: string): Promise<number> =>
    Number(
      (
        (await execute('select revision::text as revision from public.records where id = $1', [
          id,
        ])) as { readonly revision: string }[]
      )[0]?.revision,
    );
  const comment = async (
    who: Caller,
    recordId: string,
    more: Readonly<Record<string, unknown>> = {},
  ): Promise<string> =>
    String(
      detailOf(
        fine(
          await g.as(who, 'task.comment', {
            recordId,
            expectedRevision: await revisionOf(recordId),
            body: `c ${randomUUID()}`,
            audience: 'internal',
            ...more,
          }),
        ),
      )['commentId'],
    );
  const postedAt = async (recordId: string, id: string): Promise<string> => {
    const task = fine(await g.as(world.ada, 'task.read', { recordId })).body['task'] as {
      readonly comments: readonly TaskComment[];
    };
    const at = task.comments.find((one) => one.id === id)?.posted_at;
    if (at === undefined) throw new Error('that comment is not shown');
    return at;
  };
  return { revisionOf, comment, postedAt };
}

export async function createReadMentionWorld(name: string): Promise<ReadMentionWorld> {
  const g = await createGroupWorld(name);
  const { db, alpha, ada, mia } = g.chat.harness.world;
  await db.app.withBusiness(alpha, async (tx) => {
    for (const action of ['read', 'write', 'comment', 'assign'] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one transaction
      await grantTo(tx, mia as unknown as Member, action);
    }
  });
  const bell = bellOf(g);
  return { g, ada, mia, tess: g.chat.tess, ...bell, ...chatOf(g), ...tasksOf(g, bell) };
}

/** Who was told and why, by person, as a suite reads the stored entries. */
export const of = (
  ...people: readonly (readonly [Caller, string])[]
): Readonly<Record<string, string>> =>
  Object.fromEntries(people.map(([who, reason]) => [String(who.personId), reason]));

/** One person reads and comments on one task alone, by the two grants returned. */
export async function grantOn(
  w: ReadMentionWorld,
  who: Caller,
  id: string,
): Promise<readonly string[]> {
  const { db, alpha } = w.g.chat.harness.world;
  return await db.app.withBusiness(alpha, async (tx) => {
    const member = who as unknown as Member;
    const scope = { kind: 'record', id } as const;
    return [await grantTo(tx, member, 'read', scope), await grantTo(tx, member, 'comment', scope)];
  });
}
