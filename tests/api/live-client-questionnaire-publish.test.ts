// SPDX-License-Identifier: AGPL-3.0-only
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { installBrandVoiceType } from '../../packages/core-records/src/voice/brand-voice-type.ts';
import type { TenantQuery } from '../../packages/core-records/src/tenancy/database.ts';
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
/** A made-up reference file of one client, waiting for its upload. */
async function addReference(tx: TenantQuery, client: string): Promise<string> {
  const id = randomUUID();
  const object = randomUUID();
  await tx.query(
    `insert into public.client_references
       (business_id, id, client_id, uploaded_by_person_id, uploaded_by_actor_id, original_name,
        declared_type, declared_bytes, declared_digest, object_id, object_key, part_bytes)
     values ($1, $2, $3, $4, $5, 'Example file.pdf', 'application/pdf', 10, $6, $7, $8, 10)`,
    [
      world.id,
      id,
      client,
      world.ada.person,
      world.ada.actor,
      `sha256:${'0'.repeat(64)}`,
      object,
      [world.id, client, id, object].join('/'),
    ],
  );
  return id;
}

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
            [world.id, id, `Example client ${id}`, world.ada.actor],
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
          'update public.clients set archived_at=now(),archived_by_actor_id=$3 where business_id=$1 and id=$2',
          [world.id, world.clients[0], world.ada.actor],
        );
      });
      expect((await topics()).toSorted()).toEqual(clientTopics(world.clients[0]).toSorted());
      for (const signal of await signals(db.admin)) {
        expect(signal.event).toBe('changed');
        expect(Object.keys(signal.payload).toSorted()).toEqual(['id', 'r']);
        expect(JSON.stringify(signal)).not.toContain('Example industry');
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

    it('a reference file added, noted, taken to its removal or removed tells its client’s questionnaire once, without content', async () => {
      const told = [topicOf(world.id, `questionnaire:${world.clients[0]}`)];
      const file = await db.app.withBusiness(world.id, async (tx) => {
        const id = await addReference(tx, world.clients[0]);
        // One transaction's writes to one file are one signal.
        await tx.query(
          'update public.client_references set upload_id=$3 where business_id=$1 and id=$2',
          [world.id, id, 'made-up-upload'],
        );
        return id;
      });
      expect(await topics(), 'added').toEqual(told);
      const writes = {
        noted:
          "update public.client_references set likes='Example note' where business_id=$1 and id=$2",
        // A status the application may set by itself, and the one a file has before it is deleted.
        'being removed':
          "update public.client_references set status='removing' where business_id=$1 and id=$2",
        removed: 'delete from public.client_references where business_id=$1 and id=$2',
      };
      const write = async (sql: string) =>
        await db.app.withBusiness(world.id, async (tx) => await tx.query(sql, [world.id, file]));
      for (const [what, sql] of Object.entries(writes)) {
        // eslint-disable-next-line no-await-in-loop -- one file's life, in order.
        await clearSignals(db.admin);
        // eslint-disable-next-line no-await-in-loop -- one file's life, in order.
        await write(sql);
        // eslint-disable-next-line no-await-in-loop -- one file's life, in order.
        const sent = await signals(db.admin);
        expect(
          sent.map((signal) => signal.topic),
          what,
        ).toEqual(told);
        expect(sent[0]?.event).toBe('changed');
        expect(Object.keys(sent[0]?.payload ?? {}).toSorted()).toEqual(['id', 'r']);
        expect(JSON.stringify(sent)).not.toContain('Example');
      }
    });

    it('a reference file change that is rolled back, or changes nothing, publishes nothing', async () => {
      const file = await db.app.withBusiness(world.id, async (tx) => {
        const id = await addReference(tx, world.clients[1]);
        await tx.query(
          "update public.client_references set status='removing' where business_id=$1 and id=$2",
          [world.id, id],
        );
        return id;
      });
      await clearSignals(db.admin);
      await expect(
        db.app.withBusiness(world.id, async (tx) => {
          await tx.query('delete from public.client_references where business_id=$1 and id=$2', [
            world.id,
            file,
          ]);
          throw new Error('rollback');
        }),
      ).rejects.toThrow('rollback');
      await db.app.withBusiness(world.id, async (tx) => {
        await tx.query(
          'update public.client_references set likes=likes where business_id=$1 and id=$2',
          [world.id, file],
        );
      });
      expect(await topics()).toEqual([]);
    });

    it('public legal drafts and approvals emit nothing, publication is content-free, and rollback is silent', async () => {
      const id = randomUUID();
      await db.app.withBusiness(world.id, async (tx) => {
        await tx.query(
          `insert into public.legal_document_versions
          (business_id,id,document,version,body,body_digest,drafted_by_actor,
           register,register_digest,data_classes,data_classes_digest)
          values ($1,$2,'privacy-policy','1.0','Example public policy','',$3,
           '[]','made-up','[]','made-up')`,
          [world.id, id, world.ada.actor],
        );
        await tx.query(
          'update public.legal_document_versions set approved_at=now(),approved_by_actor=$3,approved_digest=body_digest where business_id=$1 and id=$2',
          [world.id, id, world.ada.actor],
        );
      });
      const messages = async () =>
        await db.admin.execute<{ topic: string; payload: Record<string, unknown> }>(
          "select topic,payload from realtime.messages where topic like 'public-legal:%'",
        );
      expect(await messages()).toEqual([]);
      await expect(
        db.app.withBusiness(world.id, async (tx) => {
          await tx.query(
            'update public.legal_document_versions set published_at=now(),published_by_actor=$3 where business_id=$1 and id=$2',
            [world.id, id, world.ada.actor],
          );
          throw new Error('rollback public publication');
        }),
      ).rejects.toThrow('rollback public publication');
      expect(await messages()).toEqual([]);
      await db.app.withBusiness(world.id, async (tx) => {
        await tx.query(
          'update public.legal_document_versions set published_at=now(),published_by_actor=$3 where business_id=$1 and id=$2',
          [world.id, id, world.ada.actor],
        );
      });
      const sent = await messages();
      expect(sent).toHaveLength(1);
      expect(sent[0]?.topic).toBe(`public-legal:${world.id}:privacy-policy`);
      expect(Object.keys(sent[0]?.payload ?? {}).toSorted()).toEqual(['id', 'r']);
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
