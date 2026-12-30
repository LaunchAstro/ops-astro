// SPDX-License-Identifier: AGPL-3.0-only
//
// Ticket #3660 (owner decision Q77): a timer starting or stopping tells each
// active owner and admin of its business, at commit, once per transaction, on
// their own `account` topic, with no time and no person. The timers here are
// Cal's, who is told of their own (#3655, `realtime-own-time-signals-...`).
// Another staff member, a former admin, an owner of another business and a
// sign-in token (a client's or signed-out page's) hear nothing of it. That the API mints `account` only
// as the reader's own person is `task-live-topics-stay-with-their-reader`'s.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { seesTeamTimers } from '../../packages/core-commands/src/reads/team-timers-role.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { createRealtimeDatabase, type RealtimeDatabase } from '../support/realtime-database.ts';
import { asIssued } from '../support/realtime-hub.ts';
import { insertActor, insertMembership, insertPerson } from '../identity/fixture.ts';
import {
  clearSignals,
  liveWorld,
  mayReceive,
  minted,
  said,
  signals,
  topicOf,
  TOPIC_SHAPE,
  type LiveWorld,
  type Signal,
} from './live-publish-world.ts';

const serverUrl = databaseUrlFromEnvironment();

let hosted: RealtimeDatabase;
let alpha: LiveWorld;
let beta: LiveWorld;
let former: string;
let cal: { readonly person: string; readonly actor: string };

const insertEntry = `insert into public.time_entries
    (business_id, id, task_id, person_id, actor_id, started_at, ad_hoc, source)
  values ($1, $2, $3, $4, $5, now() - interval '5 minutes', false, 'timer')`;
const account = (world: LiveWorld, person: string): string => topicOf(world.id, 'account', person);

async function setRole(world: LiveWorld, person: string, role: string): Promise<void> {
  await hosted.admin.execute(
    'update public.memberships set role_key = $3 where business_id = $1 and person_id = $2',
    [world.id, person, role],
  );
}

async function start(world: LiveWorld): Promise<string> {
  const id = randomUUID();
  await hosted.app.withBusiness(world.id, async (tx) => {
    await tx.query(insertEntry, [world.id, id, world.tasks[0], cal.person, cal.actor]);
  });
  return id;
}

async function stop(world: LiveWorld, entry: string): Promise<void> {
  await hosted.app.withBusiness(world.id, async (tx) => {
    await tx.query(
      `update public.time_entries set ended_at = now(), minutes = 5
        where business_id = $1 and id = $2`,
      [world.id, entry],
    );
  });
}

const quoted = (text: string | undefined): string[] =>
  [...(text ?? '').matchAll(/'([a-z][a-z0-9_]*)'/gu)].map((found) => String(found[1])).toSorted();

/** The roles the installed trigger function tells. */
async function rolesTold(): Promise<string[]> {
  const [made] = await hosted.admin.execute<{ readonly body: string }>(
    `select prosrc as body from pg_proc where oid = 'public.live_timing_changed()'::regprocedure`,
  );
  return quoted(/role_key in \(([^)]*)\)/u.exec(made?.body ?? '')?.[1]);
}

/** The roles the read's rule names. */
function rolesServed(): string[] {
  const rule = new URL(
    '../../packages/core-commands/src/reads/team-timers-role.ts',
    import.meta.url,
  );
  return quoted(/new Set\(\[([^\]]*)\]\)/u.exec(readFileSync(rule, 'utf8'))?.[1]);
}

/** The admin's topic once; not another staff member's, the former admin's, nor another business's. */
function toldOnlyTheAdmin(sent: readonly Signal[]): void {
  const lines = said(sent);
  const admin = `changed ${account(alpha, alpha.ada.person)}`;
  expect(lines.filter((line) => line === admin)).toHaveLength(1);
  expect(lines).not.toContain(`changed ${account(alpha, alpha.ben.person)}`);
  expect(lines).not.toContain(`changed ${account(alpha, former)}`);
  for (const line of lines) expect(line).not.toContain(beta.id);
  for (const signal of sent) {
    expect(signal.topic).toMatch(TOPIC_SHAPE);
    expect(Object.keys(signal.payload).toSorted()).toEqual(['id', 'r']);
    const text = JSON.stringify(signal.payload);
    expect(text).not.toMatch(/\d{4}-\d{2}-\d{2}T/u);
    expect(text).not.toContain(cal.person);
  }
}

// eslint-disable-next-line max-lines-per-function -- one suite over shared databases
describe.skipIf(serverUrl === undefined)('timing list signals', { timeout: 60_000 }, () => {
  beforeAll(async () => {
    hosted = await createRealtimeDatabase('live_timing_list');
    alpha = await liveWorld(hosted.app, 'alpha');
    beta = await liveWorld(hosted.app, 'beta');
    former = await hosted.app.withBusiness(alpha.id, async (tx) => {
      const person = await insertPerson(tx, 'Former Example');
      await tx.query(
        `insert into public.memberships (business_id, id, person_id, role_key, active, ended_at)
         values ($1, $2, $3, 'admin', false, now())`,
        [alpha.id, randomUUID(), person],
      );
      return person;
    });
    cal = await hosted.app.withBusiness(alpha.id, async (tx) => {
      const person = await insertPerson(tx, 'Cal Example');
      const actor = await insertActor(tx, person);
      await insertMembership(tx, person);
      return { person, actor };
    });
    await setRole(alpha, alpha.ada.person, 'admin');
    await setRole(beta, beta.ada.person, 'owner');
  }, 240_000);

  afterAll(async () => {
    await hosted?.drop();
  });

  beforeEach(async () => {
    await clearSignals(hosted.admin);
  });

  it("positive: a committed start and stop each tell the business's admin once, with no time or person", async () => {
    const entry = await start(alpha);
    const started = await signals(hosted.admin);
    await clearSignals(hosted.admin);
    await stop(alpha, entry);
    toldOnlyTheAdmin(started);
    toldOnlyTheAdmin(await signals(hosted.admin));
  });

  it("other staff, a former admin and another business's owner are told nothing", async () => {
    const entry = await start(alpha);
    const lines = said(await signals(hosted.admin));
    await stop(alpha, entry);
    expect(lines.some((line) => line.endsWith(alpha.ben.person))).toBe(false);
    expect(lines.some((line) => line.endsWith(former))).toBe(false);
    expect(lines.some((line) => line.includes(beta.ada.person))).toBe(false);
  });

  it.each(['owner', 'admin', 'member', 'staff', 'client'])(
    'a member holding the role %s is told only when the list is theirs to read',
    async (role) => {
      await setRole(alpha, alpha.ben.person, role);
      try {
        await stop(alpha, await start(alpha));
        const lines = said(await signals(hosted.admin));
        expect(lines).toContain(`changed ${account(alpha, alpha.ada.person)}`);
        expect(lines.includes(`changed ${account(alpha, alpha.ben.person)}`)).toBe(
          seesTeamTimers(role),
        );
        expect(lines.some((line) => line.includes(beta.id))).toBe(false);
      } finally {
        await setRole(alpha, alpha.ben.person, 'member');
      }
    },
  );

  it('the roles told of a timer are the roles the list answers', async () => {
    const told = await rolesTold();
    expect(told).toEqual(['admin', 'owner']);
    expect(told).toEqual(rolesServed());
  });

  it('a rolled-back start tells no one', async () => {
    await expect(
      hosted.app.withBusiness(alpha.id, async (tx) => {
        await tx.query(insertEntry, [
          alpha.id,
          randomUUID(),
          alpha.tasks[1],
          alpha.ada.person,
          alpha.ada.actor,
        ]);
        throw new Error('roll back');
      }),
    ).rejects.toThrow('roll back');
    expect(await signals(hosted.admin)).toEqual([]);
  });

  it("positive: the admin's own token hears their topic", async () => {
    const own = account(alpha, alpha.ada.person);
    expect(await mayReceive(hosted.admin, own, minted(alpha.id, [own]))).toBe(true);
  });

  it("a staff member's token, listing their own topic, hears nothing of the admin's", async () => {
    const theirs = minted(alpha.id, [account(alpha, alpha.ben.person)]);
    expect(await mayReceive(hosted.admin, account(alpha, alpha.ada.person), theirs)).toBe(false);
  });

  it("another business's token hears nothing of this admin's topic, even one listing it", async () => {
    const own = account(alpha, alpha.ada.person);
    expect(await mayReceive(hosted.admin, own, minted(beta.id, [own]))).toBe(false);
  });

  it('a sign-in token, as a client or signed-out page holds, hears nothing of it', async () => {
    const claims = asIssued({ sub: randomUUID(), role: 'authenticated', aud: 'authenticated' });
    expect(await mayReceive(hosted.admin, account(alpha, alpha.ada.person), claims)).toBe(false);
  });
});
