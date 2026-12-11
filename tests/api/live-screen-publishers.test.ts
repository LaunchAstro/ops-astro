// SPDX-License-Identifier: AGPL-3.0-only
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { createRealtimeDatabase, type RealtimeDatabase } from '../support/realtime-database.ts';
import { clearSignals, liveWorld, signals, topicOf, type LiveWorld } from './live-publish-world.ts';

let db: RealtimeDatabase;
let alpha: LiveWorld;
let beta: LiveWorld;
const topics = async () => (await signals(db.admin)).map((signal) => signal.topic).toSorted();
const preference = (world: LiveWorld, person: string, value: number) =>
  db.app.withBusiness(world.id, async (tx) => {
    await tx.query(
      `insert into public.person_preferences (business_id,person_id,key,value)
      values ($1,$2,'size',$3::jsonb) on conflict (business_id,person_id,key) do update set value=excluded.value`,
      [world.id, person, JSON.stringify(value)],
    );
  });

async function seedClients(world: LiveWorld): Promise<void> {
  await db.app.withBusiness(world.id, async (tx) => {
    await tx.query(
      `insert into public.clients (business_id,id,name,created_by_actor_id)
      select $1, id, 'Client ' || id::text, $3 from unnest($2::uuid[]) id`,
      [world.id, world.clients, world.ada.actor],
    );
  });
}

// eslint-disable-next-line max-lines-per-function -- one publisher suite with shared isolated databases
describe.skipIf(databaseUrlFromEnvironment() === undefined)('mounted screen publishers', () => {
  beforeAll(async () => {
    db = await createRealtimeDatabase('live_screen_publishers');
    alpha = await liveWorld(db.app, 'alpha');
    beta = await liveWorld(db.app, 'beta');
    await seedClients(alpha);
    await seedClients(beta);
  }, 240_000);
  afterAll(async () => {
    await db?.drop();
  });
  beforeEach(async () => {
    await clearSignals(db.admin);
  });

  it('a private preference tells only that person in that business, once per transaction', async () => {
    await preference(alpha, alpha.ada.person, 1);
    expect(await topics()).toEqual([topicOf(alpha.id, 'account', alpha.ada.person)]);
    await clearSignals(db.admin);
    await preference(beta, beta.ben.person, 2);
    expect(await topics()).toEqual([topicOf(beta.id, 'account', beta.ben.person)]);
  });

  it('a rolled-back document mutation sends nothing and its committed burst sends ids only', async () => {
    const folder = randomUUID();
    const write = (rollback: boolean) =>
      db.app.withBusiness(alpha.id, async (tx) => {
        await tx.query(
          `insert into public.docs_folders (business_id,id,name,created_by_actor_id) values ($1,$2,'Private folder words',$3)`,
          [alpha.id, folder, alpha.ada.actor],
        );
        await tx.query(`update public.docs_folders set name='Other secret words' where id=$1`, [
          folder,
        ]);
        if (rollback) throw new Error('rollback test');
      });
    await expect(write(true)).rejects.toThrow('rollback test');
    expect(await topics()).toEqual([]);
    await write(false);
    expect(await topics()).toEqual([topicOf(alpha.id, 'docs')]);
    for (const signal of await signals(db.admin)) {
      expect(Object.keys(signal.payload).toSorted()).toEqual(['id', 'r']);
      expect(signal.payload['r']).toMatch(/^[0-9a-f-]{36}$/u);
      expect(JSON.stringify(signal)).not.toMatch(/Private|secret|words/u);
    }
  });

  it('an agent conversation tells its exact conversation and owner history, including title changes', async () => {
    const conversation = randomUUID();
    await db.app.withBusiness(alpha.id, async (tx) => {
      await tx.query(
        `insert into public.conversations (business_id,id,owner_actor_id,owner_person_id,title) values ($1,$2,$3,$4,'Private transcript')`,
        [alpha.id, conversation, alpha.ada.actor, alpha.ada.person],
      );
      await tx.query(
        `insert into public.conversation_messages (business_id,id,conversation_id,role,author_actor_id,body) values ($1,$2,$3,'person',$4,'Private reply')`,
        [alpha.id, randomUUID(), conversation, alpha.ada.actor],
      );
    });
    expect(await topics()).toEqual(
      [
        topicOf(alpha.id, 'agent-conversation', conversation),
        topicOf(alpha.id, 'agent-history', alpha.ada.person),
      ].toSorted(),
    );
    await clearSignals(db.admin);
    await db.app.withBusiness(alpha.id, async (tx) => {
      await tx.query(`update public.conversations set title='Another name' where id=$1`, [
        conversation,
      ]);
    });
    expect(await topics()).toEqual(
      [
        topicOf(alpha.id, 'agent-conversation', conversation),
        topicOf(alpha.id, 'agent-history', alpha.ada.person),
      ].toSorted(),
    );
  });

  it('a client-specific standing mandate invalidates only that client and broad authorised readers', async () => {
    await db.admin.execute(
      `insert into public.graduation_classes (business_id,id,client_id,action_class,class_label,earned) values ($1,$2,$3,'email.send','Send','none')`,
      [alpha.id, randomUUID(), alpha.clients[0]],
    );
    expect(await topics()).toEqual(
      ['connections', 'finance']
        .flatMap((domain) => [
          topicOf(alpha.id, domain),
          topicOf(alpha.id, domain, alpha.clients[0]),
        ])
        .toSorted(),
    );
    expect((await topics()).join(' ')).not.toContain(alpha.clients[1]);
  });

  it('changing one association on a shared connection does not notify its other client', async () => {
    const connection = randomUUID();
    await db.admin.execute(
      `insert into public.connections (business_id,id,connector_key,label,status) values ($1,$2,'example','Shared source','active')`,
      [alpha.id, connection],
    );
    await db.admin.execute(
      `insert into public.connection_clients (business_id,connection_id,client_id) values ($1,$2,$3)`,
      [alpha.id, connection, alpha.clients[0]],
    );
    await clearSignals(db.admin);
    await db.admin.execute(
      `insert into public.connection_clients (business_id,connection_id,client_id) values ($1,$2,$3)`,
      [alpha.id, connection, alpha.clients[1]],
    );
    expect(await topics()).toEqual(
      [
        topicOf(alpha.id, 'connections'),
        topicOf(alpha.id, 'connections', alpha.clients[1]),
      ].toSorted(),
    );
    await clearSignals(db.admin);
    await db.admin.execute(
      `delete from public.connection_clients where business_id=$1 and connection_id=$2 and client_id=$3`,
      [alpha.id, connection, alpha.clients[1]],
    );
    expect(await topics()).toEqual(
      [
        topicOf(alpha.id, 'connections'),
        topicOf(alpha.id, 'connections', alpha.clients[1]),
      ].toSorted(),
    );
  });

  it('a scoped secret move tells the old and new clients without reaching a sibling', async () => {
    const id = randomUUID();
    await db.app.withBusiness(alpha.id, async (tx) => {
      await tx.query(
        `insert into public.custody_secrets (business_id,id,name,scope_kind,scope_id) values ($1,$2,'example.credential','party',$3)`,
        [alpha.id, id, alpha.clients[0]],
      );
    });
    expect(await topics()).toEqual(
      [
        topicOf(alpha.id, 'secrets'),
        topicOf(alpha.id, 'secrets', alpha.clients[0]),
        topicOf(alpha.id, 'connections'),
      ].toSorted(),
    );
    await clearSignals(db.admin);
    await db.app.withBusiness(alpha.id, async (tx) => {
      await tx.query(`update public.custody_secrets set scope_id=$2 where id=$1`, [
        id,
        alpha.clients[1],
      ]);
    });
    expect(await topics()).toEqual(
      [
        topicOf(alpha.id, 'secrets'),
        ...alpha.clients.map((client) => topicOf(alpha.id, 'secrets', client)),
        topicOf(alpha.id, 'connections'),
      ].toSorted(),
    );
    expect((await topics()).join(' ')).not.toContain(beta.id);
  });

  it('a review capture refreshes its exact parent review without publishing a picture body', async () => {
    const review = randomUUID();
    const revision = randomUUID();
    await db.app.withBusiness(alpha.id, async (tx) => {
      await tx.query(
        `insert into public.reviews (business_id,id,task_id,page_url,path,opened_by_actor_id,opened_by_person_id) values ($1,$2,$3,'https://example.invalid/','/',$4,$5)`,
        [alpha.id, review, alpha.tasks[0], alpha.ada.actor, alpha.ada.person],
      );
      await tx.query(
        `insert into public.review_revisions (business_id,id,review_id,number,digest,created_by_actor_id,created_by_person_id) values ($1,$2,$3,1,$4,$5,$6)`,
        [alpha.id, revision, review, 'a'.repeat(64), alpha.ada.actor, alpha.ada.person],
      );
      await tx.query(
        `insert into public.review_captures (business_id,id,revision_id,width,asked_by_actor_id,asked_by_person_id) values ($1,$2,$3,390,$4,$5)`,
        [alpha.id, randomUUID(), revision, alpha.ada.actor, alpha.ada.person],
      );
    });
    expect(await topics()).toEqual([topicOf(alpha.id, 'review', review)]);
  });

  it('installation restore health tells every business whose operations read includes that global fact', async () => {
    await db.admin.execute(`update ops.installation set operator_business_id=$1`, [alpha.id]);
    await clearSignals(db.admin);
    await db.admin.execute(
      `insert into ops.last_tested_restore (one,at) values (true,now()) on conflict (one) do update set at=excluded.at`,
    );
    expect(await topics()).toEqual(
      [alpha.id, beta.id].map((business) => topicOf(business, 'operations')).toSorted(),
    );
  });

  it('the runtime role cannot invoke a publisher directly', async () => {
    await expect(
      db.app.withBusiness(alpha.id, async (tx) => {
        await tx.query(`select public.live_screen_route($1, '{}'::jsonb, 'domain:docs')`, [
          alpha.id,
        ]);
      }),
    ).rejects.toThrow(/permission denied/u);
    expect(await topics()).toEqual([]);
  });
});
