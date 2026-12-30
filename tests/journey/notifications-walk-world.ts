// SPDX-License-Identifier: AGPL-3.0-only
//
// Who and what the notifications walk (`notifications-walk-run.ts`) finds in its private copy.
// Ada is told and Mia writes. Zed is on the team and in none of the places; Casey is a client's
// person. The five places are a channel, a group chat, a direct message, a task and a subtask,
// made through the real commands before anybody opens the app. Every word that is written, and
// every name but the open channel's, holds this run's tag, so what reached Zed or Casey is
// found by looking for it.

import { randomUUID } from 'node:crypto';
import type { CommandName } from '../../packages/core-wire/src/index.ts';
import { pathOf } from '../../packages/core-wire/src/surface.ts';
import { installBrandVoiceType } from '../../packages/core-records/src/voice/brand-voice-type.ts';
import { enrolCaller, type Caller } from '../acceptance/cast.ts';
import { bearer, call, personPath } from '../acceptance/drive.ts';
import type { World } from '../acceptance/world.ts';
import { grantTo, type Member } from '../commands/fixture.ts';
import { insertActor, insertLogin, insertMapping, insertPerson } from '../identity/fixture.ts';
import type { SignIn, SignInService } from './questionnaire-practice-sign-in.ts';
import { holdSecret } from './redact.ts';

/** The kinds of place a person is told of something in, in the order the walk goes. */
export type Kind = 'channel' | 'group chat' | 'direct message' | 'task' | 'subtask';

export interface Place {
  readonly kind: Kind;
  readonly face: 'chat' | 'task';
  /** The conversation's identifier, or the task's. */
  readonly id: string;
  /** Its name as Ada's sidebar says it. */
  readonly name: string;
  readonly address: string;
}

export interface Someone extends SignIn {
  readonly name: string;
}

export interface WalkWorld {
  readonly tag: string;
  readonly ada: Someone;
  readonly mia: Someone;
  readonly zed: Someone;
  readonly casey: Someone;
  readonly places: Readonly<Record<Kind, Place>>;
  /** A task Ada has no part in. */
  readonly elsewhere: Place;
  /** Mia takes Ada out of the group chat, which she began. */
  readonly removeAda: () => Promise<void>;
}

type Body = Readonly<Record<string, unknown>>;
type Ask = (who: Caller, name: CommandName, body: Body) => Promise<Body>;

/** One command as `who`, over the real route; one that is refused stops the run. */
const askerOf =
  (world: World): Ask =>
  async (who, name, body) => {
    const answer = await call(
      world.api,
      personPath('alpha', pathOf(name)),
      { operationId: randomUUID(), ...body },
      bearer(who.token),
    );
    if (answer.status !== 200) throw new Error(`${name} was refused: ${answer.code}`);
    return answer.body;
  };

const detailOf = (body: Body): Body => (body['detail'] ?? {}) as Body;

/** A sign-in of their own for somebody the business knows, as the sign-in service holds it. */
async function signInFor(
  world: World,
  service: SignInService,
  person: { readonly personId: string; readonly name: string },
): Promise<Someone> {
  const subject = randomUUID();
  const who = {
    email: `${person.name}-${subject.slice(0, 8)}@example.test`,
    password: holdSecret(`${person.name} ${randomUUID()}`),
  };
  await service.makeUser(subject, who);
  await world.db.app.withBusiness(world.alpha, async (tx) => {
    const login = await insertLogin(tx, subject);
    await insertMapping(tx, login, person.personId, world.ada.actorId as string);
  });
  return { ...who, name: person.name };
}

/** A client's person: no member of the business, reading that client's questionnaire alone. */
async function clientPerson(world: World): Promise<string> {
  return await world.db.app.withBusiness(world.alpha, async (tx) => {
    await installBrandVoiceType(tx);
    const clientId = randomUUID();
    await tx.query(
      `insert into public.clients (business_id, id, name, created_by_actor_id)
       values ($1, $2, $3, $4)`,
      [tx.businessId, clientId, 'Made-up Bakery', world.ada.actorId],
    );
    const personId = await insertPerson(tx, 'casey');
    const casey = { personId, actorId: await insertActor(tx, personId) } as unknown as Member;
    const scope = { kind: 'party', id: clientId } as const;
    await grantTo(tx, casey, 'read', scope, false, 'questionnaire');
    return personId;
  });
}

/** Mia writes, assigns and talks; Ada, the made-up administrator, may do all of it already. */
async function letMiaWork(world: World): Promise<void> {
  await world.db.app.withBusiness(world.alpha, async (tx) => {
    const mia = world.mia as unknown as Member;
    await grantTo(tx, mia, 'comment', undefined, false, 'chat');
    await grantTo(tx, mia, 'read', undefined, false, 'person');
  });
}

async function taskMade(ask: Ask, by: Caller, title: string, kind: Kind): Promise<Place> {
  const made = await ask(by, 'task.create', { fields: { title } });
  const id = String(made['recordId']);
  const { key } = (await ask(by, 'task.read', { recordId: id }))['task'] as {
    readonly key: string;
  };
  return { kind, face: 'task', id, name: title, address: `/task/${key}` };
}

const chatAt = (kind: Kind, id: string, name: string): Place => ({
  kind,
  face: 'chat',
  id,
  name,
  address: `/chat?conversation=${encodeURIComponent(id)}`,
});

async function placesMade(world: World, ask: Ask, tom: Caller, tag: string) {
  const { ada, mia } = world;
  // An open channel may be found by anybody on the team, so its name holds no tag.
  const begin = async (name: string, more: Body): Promise<string> =>
    String(detailOf(await ask(mia, 'chat.start_group', { name, ...more }))['conversationId']);
  const channel = await begin('launch-week', { members: [], open: true });
  await ask(ada, 'chat.join', { conversationId: channel });
  const crew = `Launch crew ${tag}`;
  const group = await begin(crew, { members: [ada.personId, tom.personId] });
  // Ada writes first, so nothing waits for her when the walk begins.
  const hello = { teammateId: mia.personId, body: `Hello ${tag}` };
  const direct = String(detailOf(await ask(ada, 'chat.send_direct', hello))['conversationId']);
  const task = await taskMade(ask, ada, `Order the cake ${tag}`, 'task');
  const subtask = await taskMade(ask, ada, `Choose the icing ${tag}`, 'subtask');
  const { revision } = (await ask(ada, 'task.read', { recordId: subtask.id }))['task'] as {
    readonly revision: number;
  };
  await ask(ada, 'task.reparent', {
    recordId: subtask.id,
    expectedRevision: revision,
    parentId: task.id,
  });
  return {
    channel: chatAt('channel', channel, 'launch-week'),
    'group chat': chatAt('group chat', group, crew),
    'direct message': chatAt('direct message', direct, mia.name),
    task,
    subtask,
  } satisfies Record<Kind, Place>;
}

/** Fill a fresh copy: the people, their sign-ins and the five places. */
export async function fillWalk(world: World, service: SignInService): Promise<WalkWorld> {
  const tag = `walk${randomUUID().slice(0, 8)}`;
  const talks = { membership: true, actions: ['comment'], collections: ['chat'] } as const;
  const zed = await enrolCaller(world.db, world.alpha, 'alpha', 'zed', talks);
  // A group chat needs a third person; Tom never signs in.
  const tom = await enrolCaller(world.db, world.alpha, 'alpha', 'tom', talks);
  await letMiaWork(world);
  const ask = askerOf(world);
  const places = await placesMade(world, ask, tom, tag);
  const elsewhere = await taskMade(ask, world.mia, `Sweep the floor ${tag}`, 'task');
  const seated = async (personId: string | null, name: string): Promise<Someone> =>
    await signInFor(world, service, { personId: String(personId), name });
  return {
    tag,
    ada: await seated(world.ada.personId, world.ada.name),
    mia: await seated(world.mia.personId, world.mia.name),
    zed: await seated(zed.personId, zed.name),
    casey: await seated(await clientPerson(world), 'casey'),
    places,
    elsewhere,
    removeAda: async () => {
      const conversationId = places['group chat'].id;
      await ask(world.mia, 'chat.change_members', {
        conversationId,
        remove: [world.ada.personId],
      });
    },
  };
}
