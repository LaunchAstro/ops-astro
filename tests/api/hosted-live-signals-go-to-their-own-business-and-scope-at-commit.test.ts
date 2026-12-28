// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: with Realtime installed a committed write tells its own business, client, map, task, conversation and person topics once, ids only, content-free
//
// #1277 PR 1: where Realtime is installed, the database tells pages a record
// changed by a content-free broadcast on private topics named by business and
// scope, at commit, once per topic and event per transaction.
//
// Feature reds: main publishes nothing, so every case here fails on main.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setReaction } from '../../packages/core-records/src/team/reactions.ts';
import { isUuid } from '../../packages/core-records/src/tenancy/ids.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { createRealtimeDatabase, type RealtimeDatabase } from '../support/realtime-database.ts';
import {
  clearSignals,
  insertRecord,
  liveWorld,
  said,
  signals,
  TOPIC_SHAPE,
  topicOf,
  type LiveWorld,
} from './live-publish-world.ts';

const serverUrl = databaseUrlFromEnvironment();

let hosted: RealtimeDatabase;
let alpha: LiveWorld;
let beta: LiveWorld;

const write = async (world: LiveWorld, sql: string, params: readonly unknown[]): Promise<void> => {
  await hosted.app.withBusiness(world.id, async (tx) => {
    await tx.query(sql, [...params]);
  });
};

const retitle = (task: string, title: string) =>
  `update public.records set data = jsonb_set(data, '{title}', to_jsonb('${title}'::text)) where id = '${task}'`;

// eslint-disable-next-line max-lines-per-function -- one suite over shared databases
describe.skipIf(serverUrl === undefined)(
  'hosted live signals: what is sent',
  { timeout: 60_000 },
  // eslint-disable-next-line max-lines-per-function -- one suite over shared databases
  () => {
    beforeAll(async () => {
      hosted = await createRealtimeDatabase('live_publish_sent');
      alpha = await liveWorld(hosted.app, 'alpha');
      beta = await liveWorld(hosted.app, 'beta');
    }, 240_000);

    afterAll(async () => {
      await hosted?.drop();
    });

    beforeEach(async () => {
      await clearSignals(hosted.admin);
    });

    // eslint-disable-next-line max-lines-per-function -- one suite over shared databases
    describe('what is sent, and where', () => {
      it('a task change in A puts signals on A topics only, named by ids alone', async () => {
        await write(alpha, retitle(alpha.tasks[0], 'renamed'), []);
        const sent = await signals(hosted.admin);
        expect(said(sent).toSorted()).toStrictEqual(
          [
            `changed ${topicOf(alpha.id, 'board')}`,
            `changed ${topicOf(alpha.id, 'party', alpha.clients[0])}`,
            `changed ${topicOf(alpha.id, 'task', alpha.tasks[0])}`,
          ].toSorted(),
        );
        for (const signal of sent) {
          expect(signal.topic).toMatch(TOPIC_SHAPE);
          expect(signal.topic).not.toContain(beta.id);
        }
      });

      it('three changes to one task in one transaction send each topic once', async () => {
        await hosted.app.withBusiness(alpha.id, async (tx) => {
          for (const title of ['one', 'two', 'three']) {
            // oxlint-disable-next-line no-await-in-loop -- one transaction's statements, in order
            await tx.query(retitle(alpha.tasks[0], title));
          }
        });
        expect(said(await signals(hosted.admin))).toHaveLength(3);
      });

      it('a payload carries the revision alone, the same for every topic of one transaction', async () => {
        await write(alpha, retitle(alpha.tasks[0], 'again'), []);
        await write(alpha, retitle(alpha.tasks[1], 'again'), []);
        const sent = await signals(hosted.admin);
        for (const signal of sent) {
          expect(Object.keys(signal.payload).every((key) => key === 'r' || key === 'id')).toBe(
            true,
          );
        }
        const revisions = new Set(sent.map((signal) => signal.payload['r']));
        expect(revisions.size).toBe(2);
      });

      it('a ticket on a map tells the map topic; the map itself changing tells it too', async () => {
        await write(alpha, retitle(alpha.ticket, 'ticket'), []);
        await write(alpha, retitle(alpha.map, 'map'), []);
        const sent = said(await signals(hosted.admin));
        expect(
          sent.filter((line) => line === `changed ${topicOf(alpha.id, 'map', alpha.map)}`),
        ).toHaveLength(2);
      });

      it('a task moved between clients twice in one transaction tells all three clients once each', async () => {
        const third = randomUUID();
        await hosted.app.withBusiness(alpha.id, async (tx) => {
          await tx.query(retitle(alpha.tasks[0], 'before the move'));
          for (const client of [alpha.clients[1], third]) {
            // oxlint-disable-next-line no-await-in-loop -- one transaction's statements, in order
            await tx.query(
              `update public.records set data = jsonb_set(data, '{client}', to_jsonb($2::text)) where id = $1`,
              [alpha.tasks[0], client],
            );
          }
        });
        const parties = said(await signals(hosted.admin)).filter((line) =>
          line.includes(':party:'),
        );
        expect(parties.toSorted()).toStrictEqual(
          [alpha.clients[0], alpha.clients[1], third]
            .map((client) => `changed ${topicOf(alpha.id, 'party', client)}`)
            .toSorted(),
        );
      });

      it('a conversation made record first, members and an unmentioned message after, is published whole at commit', async () => {
        await hosted.app.withBusiness(alpha.id, async (tx) => {
          const conversation = await insertRecord(tx, alpha.chatType, { title: 'direct' });
          for (const member of [alpha.ada, alpha.ben]) {
            // oxlint-disable-next-line no-await-in-loop -- one transaction's statements, in order
            await tx.query(
              `insert into public.team_conversation_members (business_id, conversation_id, person_id)
             values ($1, $2, $3)`,
              [tx.businessId, conversation, member.person],
            );
          }
          await insertRecord(tx, alpha.commentType, {
            conversation,
            body: 'made-up first message',
          });
          expect(said(await signals(hosted.admin)), 'nothing is sent before commit').toStrictEqual(
            [],
          );
        });
        const sent = said(await signals(hosted.admin));
        expect(sent.filter((line) => line.includes(':conversation:'))).toHaveLength(1);
        expect(sent.filter((line) => line.startsWith('joined ')).toSorted()).toStrictEqual(
          [alpha.ada, alpha.ben]
            .map((member) => `joined ${topicOf(alpha.id, 'person', member.person)}`)
            .toSorted(),
        );
      });

      it('reactions on a reply tell its conversation once unless the root is hidden', async () => {
        const { id, conversation, commentType, ada, ben } = beta;
        const thread = await hosted.app.withBusiness(id, async (tx) => {
          const message = { conversation, author: ada.actor, body: 'Example', posted_at: 'now' };
          const root = await insertRecord(tx, commentType, message);
          const reply = await insertRecord(tx, commentType, { ...message, parent: root });
          return { root, reply };
        });
        await clearSignals(hosted.admin);
        await hosted.app.withBusiness(id, async (tx) => {
          await setReaction(tx, thread.reply, ben.person, '👍', true);
          await setReaction(tx, thread.reply, ben.person, '🎉', true);
          expect(await signals(hosted.admin)).toStrictEqual([]);
        });
        const sent = await signals(hosted.admin);
        expect(said(sent)).toStrictEqual([`changed ${topicOf(id, 'conversation', conversation)}`]);
        expect(Object.keys(sent[0]?.payload ?? {}).toSorted()).toStrictEqual(['id', 'r']);
        expect(isUuid(sent[0]?.payload['id'])).toBe(true);
        expect(isUuid(sent[0]?.payload['r'])).toBe(true);
        expect(JSON.stringify(sent)).not.toContain(ben.person);
        expect(JSON.stringify(sent)).not.toContain(thread.reply);

        await write(
          beta,
          `update public.records set deleted_at = now(), deleted_by_actor_id = $3, trash_batch_id = $4
            where business_id = $1 and id = $2`,
          [id, thread.root, ada.actor, randomUUID()],
        );
        await clearSignals(hosted.admin);
        await hosted.app.withBusiness(id, async (tx) => {
          const removed = await tx.query(
            'delete from public.chat_reactions where business_id = $1 and message_id = $2 returning 1',
            [id, thread.reply],
          );
          expect(removed).toHaveLength(2);
        });
        expect(await signals(hosted.admin)).toStrictEqual([]);
      });

      it('a member leaving or reading tells no one they joined', async () => {
        await write(
          alpha,
          `update public.team_conversation_members set last_read_at = now()
          where conversation_id = $1`,
          [alpha.conversation],
        );
        await write(
          alpha,
          `update public.team_conversation_members set left_at = now()
          where conversation_id = $1 and person_id = $2`,
          [alpha.conversation, alpha.ben.person],
        );
        expect(
          said(await signals(hosted.admin)).filter((line) => line.startsWith('joined')),
        ).toStrictEqual([]);
      });

      it("an inbox item tells its recipient's person topic alone", async () => {
        await hosted.app.withBusiness(alpha.id, async (tx) => {
          await tx.query(
            `insert into public.inbox_items
             (business_id, id, recipient_person_id, subject_record_id, reason, fact_kind, fact_id)
           values ($1, $2, $3, $4, 'assignment', 'record', $4)`,
            [tx.businessId, randomUUID(), alpha.ada.person, alpha.tasks[0]],
          );
        });
        expect(said(await signals(hosted.admin))).toStrictEqual([
          `inbox ${topicOf(alpha.id, 'person', alpha.ada.person)}`,
        ]);
      });

      it.each([
        ['a person grant', 'grants'],
        ['an acting identity grant', 'grants-actor'],
        ['a membership', 'memberships'],
        ['an acting identity', 'actors'],
        ['a person login', 'person_logins'],
        ['an actor login', 'actor_logins'],
        ['an access ending', 'access_endings'],
        ['an ended session', 'ended_sessions'],
      ])(
        "%s changing tells that person's topic to mint again",
        // eslint-disable-next-line max-lines-per-function -- one table of eight stores' writes
        async (_name, store) => {
          const person = alpha.ben;
          const sql: Record<string, readonly [string, readonly unknown[]]> = {
            grants: [
              `insert into public.grants (business_id, id, subject_kind, subject_id, scope_kind,
             collection, action, can_delegate, may_permit_delegation, granted_by_actor_id)
           values ($1, gen_random_uuid(), 'person', $2, 'business', 'task', 'read', false, false, $3)`,
              [alpha.id, person.person, alpha.ada.actor],
            ],
            'grants-actor': [
              `insert into public.grants (business_id, id, subject_kind, subject_id, scope_kind,
             collection, action, can_delegate, may_permit_delegation, granted_by_actor_id)
           values ($1, gen_random_uuid(), 'actor', $2, 'business', 'task', 'read', false, false, $3)`,
              [alpha.id, person.actor, alpha.ada.actor],
            ],
            memberships: [
              'update public.memberships set role_key = role_key where person_id = $1',
              [person.person],
            ],
            actors: [
              'update public.actors set display_name = display_name where id = $1',
              [person.actor],
            ],
            person_logins: [
              'update public.person_logins set active = active where person_id = $1',
              [person.person],
            ],
            actor_logins: [
              `with login as (
             insert into public.logins (business_id, id, provider, subject)
             values ($1, gen_random_uuid(), 'supabase', gen_random_uuid()::text) returning id)
           insert into public.actor_logins (business_id, id, login_id, actor_id, active, linked_by_actor_id)
           select $1, gen_random_uuid(), login.id, $2, true, $3 from login`,
              [alpha.id, person.actor, alpha.ada.actor],
            ],
            access_endings: [
              `insert into public.access_endings (business_id, id, person_id, login_id, ended_by_actor_id)
           values ($1, gen_random_uuid(), $2, $3, $4)`,
              [alpha.id, person.person, person.login, alpha.ada.actor],
            ],
            ended_sessions: [
              `insert into public.ended_sessions (business_id, id, person_id, session_id, reason)
           values ($1, gen_random_uuid(), $2, gen_random_uuid(), 'sign_out')`,
              [alpha.id, person.person],
            ],
          };
          const [text, params] = sql[store] ?? ['', []];
          await hosted.admin.execute(text, params);
          expect(said(await signals(hosted.admin))).toContain(
            `access ${topicOf(alpha.id, 'person', person.person)}`,
          );
        },
      );
    });
  },
);
