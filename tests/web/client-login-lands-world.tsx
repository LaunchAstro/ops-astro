// SPDX-License-Identifier: AGPL-3.0-only
//
// The application over the real API, signed in by a client's login. The
// sign-in world (`tests/api/sign-in-world.ts`: the real routes and verifier,
// the sign-in role, a stand-in provider) and the browser of the sign-in page's
// proofs (`sign-in-page-world.tsx`: cookies kept as a browser keeps them,
// requests and answers held on cue). A client's login is seated as an accepted
// client invitation seats it (`invitation-seat.ts`, its own proofs in
// `tests/access/c39-c-*`): a person with a login and no membership, the two
// keys at one client, and the accepted invitation that names them, so a
// teammate's `client_login.revoke` ends it as it ends a real one. Every name
// and address is made up.

import { randomUUID } from 'node:crypto';
import { act, useState, type ReactElement } from 'react';
import { App } from '../../apps/web/src/App.tsx';
import { SessionStore } from '../../apps/web/src/session/token.ts';
import { seatAs } from '../../packages/core-commands/src/commands/invitation-seat.ts';
import { executeCommand } from '../../packages/core-commands/src/commands/envelope.ts';
import type { CommandResult } from '../../packages/core-commands/src/commands/register-store.ts';
import { installBrandVoiceType } from '../../packages/core-records/src/voice/brand-voice-type.ts';
import { isCommandRefusal } from '../../packages/core-commands/src/commands/refusal.ts';
import { world } from '../api/sign-in-world.ts';
import { grantTo, type Member } from '../commands/fixture.ts';
import { insertActor, insertLogin, insertMapping, insertPerson } from '../identity/fixture.ts';
import { mount, settle, type Mounted } from '../surfaces/mount.tsx';
import { GOTRUE, signInAs, until, type Browser, type Person } from './sign-in-page-world.tsx';

/** One made-up client with a login seated at it. */
export interface Seated {
  readonly business: string;
  readonly key: 'alpha' | 'bravo';
  readonly clientId: string;
  readonly name: string;
  readonly personId: string;
}

const owners = new Set<string>();

/** The business's owner, holding `access:share` there so their revoke is a teammate's. */
async function ownerOf(key: 'alpha' | 'bravo'): Promise<Member> {
  const owner = (key === 'alpha' ? world.ada : world.bea) as unknown as Member;
  const business = key === 'alpha' ? world.alpha : world.bravo;
  if (!owners.has(business)) {
    owners.add(business);
    await world.db.app.withBusiness(business, async (tx) => {
      await installBrandVoiceType(tx);
      await grantTo(tx, owner, 'share', undefined, false, 'access');
    });
  }
  return owner;
}

/** A client of `key` named `name`; its client record comes with it. */
export async function clientOf(key: 'alpha' | 'bravo', name: string): Promise<string> {
  const owner = await ownerOf(key);
  const clientId = randomUUID();
  await world.db.app.withBusiness(key === 'alpha' ? world.alpha : world.bravo, async (tx) => {
    await tx.query(
      `insert into public.clients (business_id, id, name, created_by_actor_id)
       values ($1, $2, $3, $4)`,
      [tx.businessId, clientId, `${name} ${clientId.slice(0, 6)}`, owner.actorId],
    );
  });
  return clientId;
}

/** `who`'s login, seated at `clientId` of `key` as an accepted client invitation seats it. */
export async function seatedAt(
  key: 'alpha' | 'bravo',
  clientId: string,
  who: Person,
): Promise<Seated> {
  const owner = await ownerOf(key);
  const business = key === 'alpha' ? world.alpha : world.bravo;
  return await world.db.app.withBusiness(business, async (tx) => {
    const personId = await insertPerson(tx, 'Casey Contact');
    await insertActor(tx, personId);
    const loginId = await insertLogin(tx, who.subject);
    await insertMapping(tx, loginId, personId, owner.actorId as string);
    await seatAs(tx, {
      personId,
      roleKey: 'client',
      clientId,
      inviter: owner.actorId as string,
    });
    const invitationId = randomUUID();
    await tx.query(
      `insert into public.invitations (business_id, id, person_id, role_key, address, state,
                                       expires_at, created_by_actor_id, ended_at, client_id)
       values ($1, $2, $3, 'client', $4, 'accepted',
               clock_timestamp() + interval '7 days', $5, clock_timestamp(), $6)`,
      [tx.businessId, invitationId, personId, who.email.toLowerCase(), owner.actorId, clientId],
    );
    // As acceptance leaves it: the login the invitation provisioned, settled.
    await tx.query(
      `insert into public.login_provisions (business_id, id, invitation_id, login_id, state)
       values ($1, gen_random_uuid(), $2, $3, 'done')`,
      [tx.businessId, invitationId, loginId],
    );
    const [row] = await tx.query<{ name: string }>('select name from clients where id = $1', [
      clientId,
    ]);
    return { business, key, clientId, name: String(row?.name), personId };
  });
}

/** A teammate (the owner) ends the client's login, as the contacts card's End login does. */
export async function revoked(at: Seated): Promise<string> {
  const owner = await ownerOf(at.key);
  const result: CommandResult = await executeCommand(
    world.db.app,
    at.business,
    owner.presented,
    'api',
    { command: 'client_login.revoke', operationId: randomUUID(), clientId: at.clientId } as never,
  );
  return isCommandRefusal(result) ? result.code : 'applied';
}

export interface Opened {
  readonly view: Mounted;
  /** Every address the application moved to. */
  readonly seen: string[];
  readonly sessions: SessionStore;
  /** The address the application is drawing now. */
  readonly here: () => string;
  /** Type an address into the bar, as a person does. */
  readonly go: (address: string) => Promise<void>;
}

const nothing = (): void => {};

/** The application at `address`, its calls through `using`, on `storage` (the tab's by default). */
export async function openApp(
  using: Browser,
  address = '/sign-in',
  storage: Storage = window.sessionStorage,
): Promise<Opened> {
  const sessions = new SessionStore(storage);
  const seen: string[] = [];
  let current = address;
  let move: (next: string) => void = nothing;
  function Harness(): ReactElement {
    const [path, setPath] = useState(address);
    current = path;
    move = setPath;
    return (
      <App
        path={path}
        navigate={(next) => {
          seen.push(next);
          setPath(next);
        }}
        sessions={sessions}
        gotrueUrl={GOTRUE}
        apiOrigin=""
        fetch={using.fetch}
        storage={storage}
      />
    );
  }
  const view = await mount(<Harness />);
  const go = async (next: string): Promise<void> => {
    await act(async () => {
      move(next);
      await Promise.resolve();
    });
    await settle();
  };
  return { view, seen, sessions, here: () => current, go };
}

/** Sign `who` in on the application's own sign-in page, and wait until it has left it. */
export async function signedInAs(opened: Opened, who: Person): Promise<void> {
  await signInAs({ view: opened.view, landed: [] }, who);
  await until(
    () => opened.sessions.session !== null || opened.view.find('#signin-password-error') !== null,
    'the sign-in ends',
  );
  await settle();
}

/**
 * Its questionnaire drawn with the AI permission card answered: the card's own
 * read goes out once the page draws, so a case that next types an address or
 * ends the access waits for it, or that read lands in what comes after.
 */
export async function landed(page: Opened, what: string): Promise<void> {
  await until(
    () => page.view.find('[data-screen="brand-voice"] [data-ai-permission]') !== null,
    what,
  );
}

/** The API paths the browser sent after `from` (an index into `sent`), operations only. */
export const operationsSince = (using: Browser, from: number): readonly string[] =>
  using.sent
    .slice(from)
    .map((one) => one.path)
    .filter((path) => path.startsWith('/api/b/'))
    .map((path) => path.split('/').slice(-2).join('.'));

/** A moment for effects and answers to land. */
export async function aMoment(ms = 300): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => {
      setTimeout(resolve, ms);
    });
  });
}
