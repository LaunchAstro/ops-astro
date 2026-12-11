// SPDX-License-Identifier: AGPL-3.0-only
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { installBrandVoiceType } from '../../packages/core-records/src/voice/brand-voice-type.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { createRealtimeDatabase, type RealtimeDatabase } from '../support/realtime-database.ts';
import {
  clearSignals,
  insertRecord,
  liveWorld,
  signals,
  topicOf,
  type LiveWorld,
} from './live-publish-world.ts';

let db: RealtimeDatabase;
let world: LiveWorld;
let answer: string;
const topics = async () => (await signals(db.admin)).map((signal) => signal.topic);
const clientTopics = (id: string) =>
  ['clients', `client:${id}`, `questionnaire:${id}`].map((part) => topicOf(world.id, part));

describe.skipIf(databaseUrlFromEnvironment() === undefined)(
  'CRM and questionnaire transactional live publishers',
  // eslint-disable-next-line max-lines-per-function -- one real hosted database shared by transactional publisher cases.
  () => {
    beforeAll(async () => {
      db = await createRealtimeDatabase('live_client_questionnaire');
      world = await liveWorld(db.app, 'client-questionnaire');
      await db.app.withBusiness(world.id, async (tx) => {
        for (const id of world.clients) {
          // eslint-disable-next-line no-await-in-loop -- create client anchors in the same business transaction.
          await tx.query(
            'insert into public.clients (business_id,id,name,created_by_actor_id) values ($1,$2,$3,$4)',
            [world.id, id, 'Example client', world.ada.actor],
          );
        }
        await installBrandVoiceType(tx);
        const [type] = await tx.query<{ id: string }>(
          "select id from public.record_types where business_id=$1 and key='brand_voice'",
          [world.id],
        );
        answer = await insertRecord(tx, String(type?.id), {});
        await tx.query(
          'insert into public.live_record_links (business_id,id,link_type,from_record_id,to_record_id) values ($1,$2,$3,$4,$5)',
          [world.id, randomUUID(), 'brand_voice', world.clients[0], answer],
        );
      });
    }, 240_000);
    afterAll(async () => {
      await db?.drop();
    });
    beforeEach(async () => {
      await clearSignals(db.admin);
    });

    it('a client edit tells its book and own detail/questionnaire once, with no sibling or content', async () => {
      await db.app.withBusiness(world.id, async (tx) => {
        await tx.query(
          "update public.records set data = jsonb_set(data,'{industry}','\"Example industry\"') where business_id=$1 and id=$2",
          [world.id, world.clients[0]],
        );
        await tx.query(
          "update public.clients set name='Renamed example' where business_id=$1 and id=$2",
          [world.id, world.clients[0]],
        );
      });
      expect((await topics()).toSorted()).toEqual(clientTopics(world.clients[0]).toSorted());
      for (const signal of await signals(db.admin)) {
        expect(signal.event).toBe('changed');
        expect(Object.keys(signal.payload).toSorted()).toEqual(['id', 'r']);
        expect(JSON.stringify(signal)).not.toContain('Renamed example');
      }
    });

    it('an answer change reaches only its linked client; a rollback publishes nothing', async () => {
      await db.app.withBusiness(world.id, async (tx) => {
        await tx.query(
          "update public.records set data=jsonb_build_object('q_9b3091711feb',jsonb_build_object('main','Example answer','followup','','note','')) where business_id=$1 and id=$2",
          [world.id, answer],
        );
      });
      expect((await topics()).toSorted()).toEqual(clientTopics(world.clients[0]).toSorted());
      await clearSignals(db.admin);
      await expect(
        db.app.withBusiness(world.id, async (tx) => {
          await tx.query(
            "update public.records set data=jsonb_build_object('q_9b3091711feb',jsonb_build_object('main','Example answer','followup','','note','')) where business_id=$1 and id=$2",
            [world.id, answer],
          );
          throw new Error('rollback');
        }),
      ).rejects.toThrow('rollback');
      expect(await topics()).toEqual([]);
    });

    it('moving an answer link tells both old and new client scopes', async () => {
      await db.app.withBusiness(world.id, async (tx) => {
        await tx.query(
          'delete from public.live_record_links where business_id=$1 and to_record_id=$2',
          [world.id, answer],
        );
        await tx.query(
          'insert into public.live_record_links (business_id,id,link_type,from_record_id,to_record_id) values ($1,$2,$3,$4,$5)',
          [world.id, randomUUID(), 'brand_voice', world.clients[1], answer],
        );
      });
      expect((await topics()).toSorted()).toEqual(
        [
          ...new Set([...clientTopics(world.clients[0]), ...clientTopics(world.clients[1])]),
        ].toSorted(),
      );
    });
  },
);
