// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: #3032: a party task:read grant reaches a client's tasks in the inbox, inbox email and live digest for staff only; an outside person is withheld an unshared task of that client and still reads the one shared with them
//
// #3032. A party `task:read` grant reaches a client's tasks for staff only
// (`clientTaskRead`, #3038): an outside person stands on the client through it
// but reads only the tasks shared with them. The inbox asks the same grants
// (`taskAccess`, `readableNow`, `readScopes`, `REACH`), so an item about an
// unshared task of that client is withheld from the outside person, in the app
// and in the email paths, while staff holding the same grant still read it.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it as vitestIt } from 'vitest';
import { issueGrant } from '../../packages/core-records/src/authority/grants.ts';
import { shareRecord } from '../../packages/core-records/src/authority/shares.ts';
import {
  readableNow,
  readScopes,
  REACH,
  taskAccess,
} from '../../packages/core-records/src/inbox/access.ts';
import { raiseInboxItem } from '../../packages/core-records/src/inbox/items.ts';
import { readInboxItems } from '../../packages/core-records/src/inbox/read.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { insertActor, insertPerson } from '../identity/fixture.ts';
import {
  clientTask,
  clientTaskWorld,
  scopedMember,
  type ClientTaskWorld,
} from './client-task-scope-world.ts';

const serverUrl = databaseUrlFromEnvironment();
const it = serverUrl === undefined ? vitestIt.skip : vitestIt;

let w: ClientTaskWorld;
/** A person with no membership, standing on the client by a party `task:read` grant. */
let outside: string;
/** A staff member holding the same party grant. */
let staff: string;
/** A task of the client shared with the outside person, and one shared with nobody. */
let shared: string;
let unshared: string;

beforeAll(async () => {
  if (serverUrl === undefined) return;
  w = await clientTaskWorld('inbox_outside_party');
  staff = (await scopedMember(w)).member.personId;
  shared = await clientTask(w, w.client);
  unshared = w.task;
  outside = await w.db.app.withBusiness(w.alpha, async (tx) => {
    const personId = await insertPerson(tx, 'outside');
    await insertActor(tx, personId);
    const granted = await issueGrant(tx, [], {
      subject: { kind: 'person', id: personId },
      collection: 'task',
      action: 'read',
      scope: { kind: 'party', id: w.client },
      parentGrantId: null,
      grantedByActorId: w.ada.actorId,
    });
    if (!granted.ok) throw new Error(granted.refusal.code);
    const share = await shareRecord(
      tx,
      { personId: w.ada.personId, actorId: w.ada.actorId },
      { collection: 'task', recordId: shared, personId },
    );
    if (!share.ok) throw new Error(share.refusal.code);
    return personId;
  });
}, 180_000);
afterAll(async () => await w?.db.drop());

const access = async (person: string, task: string) =>
  await w.db.app.withBusiness(w.alpha, async (tx) => await taskAccess(tx, person, task));

/** `readableNow` as the email paths ask it, for one person and task. */
const readsNow = async (person: string, task: string): Promise<boolean> =>
  await w.db.app.withBusiness(w.alpha, async (tx) => {
    const [row] = await tx.query<{ readonly readable: boolean }>(
      `select ${readableNow('$2::uuid', "'infinity'")} as readable
         from public.records r where r.business_id = $1 and r.id = $3`,
      [tx.businessId, person, task],
    );
    return row?.readable === true;
  });

/** The client ids `readScopes` and `REACH` say a person reads tasks of. */
const parties = async (person: string) =>
  await w.db.app.withBusiness(w.alpha, async (tx) => {
    const [reach] = await tx.query<{ readonly parties: readonly string[] }>(
      `${REACH} select parties::text[] as parties from reach`,
      [tx.businessId, person],
    );
    return { scopes: (await readScopes(tx, person)).parties, reach: reach?.parties ?? [] };
  });

/** What the person's inbox shows of an item raised to them about `task`. */
const inboxShows = async (person: string, task: string) =>
  await w.db.app.withBusiness(w.alpha, async (tx) => {
    const id = await raiseInboxItem(tx, {
      recipientPersonId: person,
      subjectRecordId: task,
      reason: 'mention',
      fact: { kind: 'record', id: randomUUID() },
    });
    const item = (await readInboxItems(tx, person)).find((one) => one.id === id);
    return {
      access: item?.access,
      title: item?.access === 'readable' ? item.task.title : undefined,
    };
  });

it('an outside person holding a party grant is withheld an unshared task of that client', async () => {
  expect({
    access: await access(outside, unshared),
    readsNow: await readsNow(outside, unshared),
    inbox: await inboxShows(outside, unshared),
    parties: await parties(outside),
  }).toEqual({
    access: 'withheld',
    readsNow: false,
    inbox: { access: 'withheld', title: undefined },
    parties: { scopes: [], reach: [] },
  });
});

it('the outside person still reads the task shared with them', async () => {
  expect({
    access: await access(outside, shared),
    readsNow: await readsNow(outside, shared),
    inbox: await inboxShows(outside, shared),
  }).toEqual({
    access: 'readable',
    readsNow: true,
    inbox: { access: 'readable', title: 'Client scope proof' },
  });
});

it("staff holding the same party grant still read every one of the client's tasks", async () => {
  expect({
    access: await access(staff, unshared),
    readsNow: await readsNow(staff, unshared),
    inbox: await inboxShows(staff, unshared),
    parties: await parties(staff),
  }).toEqual({
    access: 'readable',
    readsNow: true,
    inbox: { access: 'readable', title: 'Client scope proof' },
    parties: { scopes: [w.client], reach: [w.client] },
  });
});
