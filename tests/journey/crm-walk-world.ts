// SPDX-License-Identifier: AGPL-3.0-only
//
// Who and what the client pages' walk (`crm-walk-run.ts`) finds in its private copy. Ada changes
// things and Rae watches and types. Zed is on the team and reaches another client alone. Casey,
// the client's own person, has the References page; `crm-walk-file.ts` sends their files. The
// walked clients' names and all that is written about them hold this run's tag, so what reached
// Zed, or Rae once the right was gone, is found by looking for it.

import { randomUUID } from 'node:crypto';
import { checkLines } from '../../packages/core-records/src/people/contact-values.ts';
import { addContact } from '../../packages/core-records/src/people/contacts.ts';
import { writeComment } from '../../packages/core-records/src/tasks/comments.ts';
import { deriveSource } from '../../packages/core-records/src/tasks/placement.ts';
import { installBrandVoiceType } from '../../packages/core-records/src/voice/brand-voice-type.ts';
import { enrolCaller, type Caller } from '../acceptance/cast.ts';
import type { World } from '../acceptance/world.ts';
import { grantTo, type Member } from '../commands/fixture.ts';
import { insertLogin, insertMapping } from '../identity/fixture.ts';
import { askerOf, detailOf, sendsFile, type Ask, type ClientFile } from './crm-walk-file.ts';
import type { SignIn, SignInService } from './questionnaire-practice-sign-in.ts';
import { holdSecret } from './redact.ts';

export interface Named {
  readonly id: string;
  readonly name: string;
}

export interface CrmWorld {
  readonly tag: string;
  readonly ada: SignIn;
  readonly rae: SignIn;
  readonly zed: SignIn;
  readonly casey: SignIn;
  readonly client: Named;
  readonly contact: Named;
  /** Another client of the business, still a lead. */
  readonly lead: Named;
  readonly leadContact: Named;
  /** The one client Zed reaches; its name holds no tag. */
  readonly other: Named;
  /** Ada records an onboarding step as done, by the step's key. */
  readonly stepDone: (key: string, result: string) => Promise<void>;
  readonly sendFile: () => Promise<ClientFile>;
  /** A contact and a step's comment are written and the whole of it is rolled back. */
  readonly rolledBack: (words: string) => Promise<void>;
  /** The revision the contact stands at. */
  readonly contactRevision: () => Promise<number>;
  /** Ada takes away every right Rae holds. */
  readonly takeAway: () => Promise<void>;
}

/** A sign-in of their own for somebody the business knows, as the sign-in service holds it. */
async function signInFor(world: World, service: SignInService, who: Caller): Promise<SignIn> {
  const subject = randomUUID();
  const signIn = {
    email: `${who.name}-${subject.slice(0, 8)}@example.test`,
    password: holdSecret(`${who.name} ${randomUUID()}`),
  };
  await service.makeUser(subject, signIn);
  await world.db.app.withBusiness(world.alpha, async (tx) => {
    const login = await insertLogin(tx, subject);
    await insertMapping(tx, login, String(who.personId), String(world.ada.actorId));
  });
  return signIn;
}

const NOBODY = { membership: true, actions: [], collections: [] } as const;

const linesOf = (name: string) => {
  const checked = checkLines({ name }, true);
  if (!checked.ok) throw new Error(`the contact was refused: ${checked.refusal.code}`);
  return checked.lines;
};

/** A client and its main contact, as Ada makes them. */
async function clientMade(
  world: World,
  ask: Ask,
  fields: Readonly<Record<string, string>>,
  person: string,
): Promise<{ readonly client: Named; readonly contact: Named }> {
  const made = await ask(world.ada, 'record.create', { type: 'client', fields });
  const id = String(detailOf(made)['recordId']);
  const added = await world.db.app.withBusiness(
    world.alpha,
    async (tx) =>
      await addContact(tx, {
        clientId: id,
        actorId: String(world.ada.actorId),
        byAgent: false,
        lines: linesOf(person),
        main: true,
      }),
  );
  if (!added.ok) throw new Error(`the contact was refused: ${added.refusal.code}`);
  return {
    client: { id, name: String(fields['name']) },
    contact: { id: added.personId, name: person },
  };
}

/** The steps of the client's onboarding, each by its key: the task it is. */
async function onboardingBegun(
  world: World,
  ask: Ask,
  clientId: string,
): Promise<ReadonlyMap<string, string>> {
  const begun = await ask(world.ada, 'onboarding.start', { clientId, templateKey: 'standard' });
  const steps = detailOf(begun)['steps'] as readonly {
    readonly key: string;
    readonly taskId: string;
  }[];
  return new Map(steps.map(({ key, taskId }) => [key, taskId]));
}

/** Both are really written before the rollback, and neither is there after it. */
const rollsBack =
  (world: World, clientId: string, taskId: string) =>
  async (words: string): Promise<void> => {
    const actorId = String(world.ada.actorId);
    let wrote = false;
    try {
      await world.db.app.withBusiness(world.alpha, async (tx) => {
        const contact = { clientId, actorId, byAgent: false, lines: linesOf(words), main: true };
        const added = await addContact(tx, contact);
        await writeComment(tx, world.spineAlpha.taskCommentTypeId, {
          taskId,
          authorActorId: actorId,
          commentType: 'system',
          audience: 'internal',
          body: words,
          source: deriveSource('person', 'api'),
        });
        wrote = added.ok;
        throw new Error('rolled back on purpose');
      });
    } catch (error) {
      if (!wrote) throw error;
    }
    const [left] = await world.db.admin.execute<{ readonly rows: number }>(
      `select count(*)::int as rows from public.records where strpos(data::text, $1) > 0`,
      [words],
    );
    if (left?.rows !== 0) throw new Error('the change was not rolled back');
  };

/** Rae reads the business's tasks, and so its clients, and the walked client's own answers. */
async function raeMay(world: World, rae: Caller, clientId: string): Promise<readonly string[]> {
  return await world.db.app.withBusiness(world.alpha, async (tx) => {
    const who = rae as unknown as Member;
    const at = { kind: 'party', id: clientId } as const;
    return [
      await grantTo(tx, who, 'read'),
      await grantTo(tx, who, 'read', at, false, 'questionnaire'),
    ];
  });
}

async function letOthers(world: World, zed: Caller, other: string, casey: Caller, client: string) {
  await world.db.app.withBusiness(world.alpha, async (tx) => {
    await grantTo(tx, zed as unknown as Member, 'read', { kind: 'party', id: other });
    const at = { kind: 'party', id: client } as const;
    // The two an accepted invitation gives.
    await grantTo(tx, casey as unknown as Member, 'read', at, false, 'questionnaire');
    await grantTo(tx, casey as unknown as Member, 'write', at, false, 'questionnaire');
  });
}

async function revisionOf(
  world: World,
  ask: Ask,
  clientId: string,
  contactId: string,
): Promise<number> {
  const read = await ask(world.ada, 'record.get', { recordId: clientId });
  const contacts = read['contacts'] as readonly {
    readonly personId: string;
    readonly revision: number;
  }[];
  const found = contacts.find(({ personId }) => personId === contactId);
  if (found === undefined) throw new Error('the contact is not on the record');
  return found.revision;
}

async function takenAway(world: World, ask: Ask, held: readonly string[]): Promise<void> {
  for (const grantId of held) {
    // eslint-disable-next-line no-await-in-loop -- one right after the other
    await ask(world.ada, 'access.revoke', { grantId });
  }
}

/** Fill a fresh copy: the people, their sign-ins, three clients and one onboarding. */
export async function fillCrm(world: World, service: SignInService): Promise<CrmWorld> {
  const tag = `walk${randomUUID().slice(0, 8)}`;
  await world.db.app.withBusiness(world.alpha, async (tx) => {
    await installBrandVoiceType(tx);
  });
  const ask = askerOf(world);
  const bakery = { name: `Bakery ${tag}`, lifecycle: 'Active' };
  const { client, contact } = await clientMade(world, ask, bakery, `Casey ${tag}`);
  const cafe = { name: `Cafe ${tag}`, lifecycle: 'Lead' };
  const lead = await clientMade(world, ask, cafe, `Lee ${tag}`);
  const florist = { name: 'Neighbouring Florist', lifecycle: 'Active' };
  const { client: other } = await clientMade(world, ask, florist, 'Flo Neighbour');
  const tasks = await onboardingBegun(world, ask, client.id);
  const rae = await enrolCaller(world.db, world.alpha, 'alpha', 'rae', NOBODY);
  const zed = await enrolCaller(world.db, world.alpha, 'alpha', 'zed', NOBODY);
  const outside = { ...NOBODY, membership: false };
  const casey = await enrolCaller(world.db, world.alpha, 'alpha', 'casey', outside);
  const held = await raeMay(world, rae, client.id);
  await letOthers(world, zed, other.id, casey, client.id);
  const taskOf = (key: string): string => {
    const taskId = tasks.get(key);
    if (taskId === undefined) throw new Error(`the onboarding has no step ${key}`);
    return taskId;
  };
  return {
    tag,
    ada: await signInFor(world, service, world.ada),
    rae: await signInFor(world, service, rae),
    zed: await signInFor(world, service, zed),
    casey: await signInFor(world, service, casey),
    client,
    contact,
    lead: lead.client,
    leadContact: lead.contact,
    other,
    stepDone: async (key, result) => {
      const body = { recordId: taskOf(key), outcome: 'done', result };
      await ask(world.ada, 'onboarding.step_result', body);
    },
    sendFile: sendsFile(world, ask, casey, { clientId: client.id, tag }),
    rolledBack: rollsBack(world, client.id, taskOf('welcome-email')),
    contactRevision: async () => await revisionOf(world, ask, client.id, contact.id),
    takeAway: async () => await takenAway(world, ask, held),
  };
}
