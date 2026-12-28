// SPDX-License-Identifier: AGPL-3.0-only
//
// The named owner's way back (#4075) through the endings worker as it runs: its
// own process, with its documented settings and nothing of this one's, the
// keyring this process holds among them.

import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, expect, it as test } from 'vitest';
import { verifyAuditChain } from '../../packages/core-commands/src/commands/audit.ts';
import { credentialKeyring } from '../../packages/core-records/src/authority/credential-keys.ts';
import { ownerResetSubkey } from '../../packages/core-records/src/authority/credential-mac.ts';
import { checkOwnerResets, layOwnerResetMark } from '../../scripts/ops/owner-reset-key.ts';
import { serverUrl } from '../acceptance/world.ts';
import { insertActor, insertLogin, insertPerson } from '../identity/fixture.ts';
import { harness, useEndAccessWorld } from './c58-end-access-world.ts';
import { served, type Enrolled } from './c59-factor-reset-world.ts';
import { age, ask, factorStatus, namedOwner, query, workerSaid } from './owner-way-back-world.ts';

useEndAccessWorld();

const it = serverUrl === undefined ? test.skip : test;

const main = { old: randomBytes(32), new: randomBytes(32) };
const ring = credentialKeyring(
  'main/new',
  new Map([
    ['main/old', main.old],
    ['main/new', main.new],
  ]),
);
const settingsOf = (keyId: string, bytes: Buffer) => ({
  OWNER_RESET_AUDIT_KEY_ID: keyId,
  OWNER_RESET_AUDIT_KEY: ownerResetSubkey(bytes).toString('base64url'),
});
const OLD = settingsOf('main/old', main.old);
const NEW = settingsOf('main/new', main.new);

/** The sign-in service on a loopback: it agrees to everything, and keeps what it was asked. */
const asked: string[] = [];
let service: Server;
beforeAll(async () => {
  service = createServer((request, response) => {
    asked.push(`${request.method ?? ''} ${request.url ?? ''}`);
    request.resume();
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end('{}');
  });
  await new Promise<void>((resolve) => {
    service.listen(0, '127.0.0.1', resolve);
  });
});
afterAll(async () => {
  await new Promise((resolve) => {
    service.close(resolve);
  });
});
/** The worker's own login for the way back, as the set-up makes it: its one group, taken by name. */
const LOGIN = `way_back_login_${randomUUID().slice(0, 8)}`;
const PASSWORD = randomUUID();
beforeAll(async () => {
  if (serverUrl === undefined) return;
  await query(
    `create role ${LOGIN} login noinherit nosuperuser nocreatedb nocreaterole noreplication
       nobypassrls connection limit 3 password '${PASSWORD}'`,
  );
  await query(`grant ops_astro_way_back_worker to ${LOGIN} with inherit false`);
  await query(`grant connect on database "${harness.world.db.name}" to ${LOGIN}`);
});
afterAll(async () => {
  if (serverUrl === undefined) return;
  await query(`drop owned by ${LOGIN}`);
  await query(`drop role ${LOGIN}`);
});
beforeEach(async () => {
  asked.length = 0;
  if (serverUrl !== undefined) await place('main/new');
});

const place = async (keyId: string): Promise<void> => {
  const key = ring.ownerResetKey(keyId);
  if (key === undefined) throw new Error('no such key');
  await layOwnerResetMark(harness.world.db.admin, key);
};

/** One pass of the worker's own process: `settings` beside the documented ones, and nothing inherited. */
async function worker(settings: Readonly<Record<string, string>>): Promise<string> {
  const admin = new URL(serverUrl as string);
  admin.pathname = `/${harness.world.db.name}`;
  const back = new URL(admin);
  back.username = LOGIN;
  back.password = PASSWORD;
  const child = spawn(process.execPath, ['apps/endings/main.ts', '--once'], {
    env: {
      PATH: process.env['PATH'] ?? '',
      DATABASE_URL: harness.world.db.appUrl,
      DATABASE_ADMIN_URL: admin.toString(),
      DATABASE_WAY_BACK_URL: back.toString(),
      GOTRUE_URL: `http://127.0.0.1:${String((service.address() as AddressInfo).port)}`,
      SUPABASE_SERVICE_KEY: 'made-up-service-key',
      ...settings,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let said = '';
  for (const stream of [child.stdout, child.stderr])
    stream.on('data', (chunk: Buffer) => {
      said += chunk.toString('utf8');
    });
  await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', resolve);
  });
  return said;
}

/** All that a reset changes, for this owner. */
const standing = async (owner: Enrolled) => ({
  factor: await factorStatus(owner),
  session: (await served(owner.token)).status,
  rows: await query(
    `select (select count(*)::int from public.factor_resets where person_id = $1) as resets,
            (select count(*)::int from public.audit_events
              where command = 'owner.reset_by_recovery_login') as events`,
    [owner.person.personId],
  ),
});

/** Somebody else, whose access was ended and whose step is owed; their login's subject. */
async function leaver(): Promise<string> {
  const subject = randomUUID();
  await harness.world.db.app.withBusiness(harness.world.alpha, async (tx) => {
    const person = await insertPerson(tx, 'Made-up leaver');
    const actor = await insertActor(tx, person);
    const login = await insertLogin(tx, subject);
    await tx.query(
      `insert into public.access_endings (business_id, person_id, login_id, ended_by_actor_id)
       values ($1, $2, $3, $4)`,
      [tx.businessId, person, login, actor],
    );
  });
  return subject;
}

const chain = async () =>
  await harness.world.db.app.withBusiness(harness.world.alpha, verifyAuditChain);

const checked = async () =>
  (await checkOwnerResets(harness.world.db.admin, ring.ownerResetKey)).at(-1);

it('the worker, with its own key alone, carries the reset out, and its event proves true', async () => {
  const owner = await namedOwner('ora');
  expect(await ask()).toBe('asked');
  const said = await worker(NEW);
  expect(said).toContain('"wayBack":"ready"');
  expect(await factorStatus(owner)).toBe('removed');
  expect((await served(owner.token)).status).toBe(401);
  expect(await checked()).toMatchObject({ keyId: 'main/new', found: 'true' });
  expect(await chain()).toMatchObject({ intact: true });
  for (const secret of Object.values(NEW).slice(1)) expect(said).not.toContain(secret);
});

it('without the right key nothing is changed, it is said, and the endings of others go on', async () => {
  const owner = await namedOwner('pia');
  expect(await ask()).toBe('asked');
  const before = await standing(owner);
  const subject = await leaver();
  const other = settingsOf('main/new', randomBytes(32));
  const cases: readonly (readonly [string, Readonly<Record<string, string>>])[] = [
    ['no-audit-key', {}],
    ['malformed-audit-key', { ...NEW, OWNER_RESET_AUDIT_KEY: 'c2hvcnQ' }],
    ['malformed-audit-key', { ...NEW, OWNER_RESET_AUDIT_KEY_ID: 'an id' }],
    ['wrong-audit-key', other],
    ['wrong-audit-key', OLD],
    ['keyring-present', { ...NEW, DELEGATION_CREDENTIAL_KEY_ID: 'main/new' }],
  ];
  for (const [word, settings] of cases) {
    // oxlint-disable-next-line no-await-in-loop -- one pass after another
    const said = await worker(settings);
    expect(said).toContain(`endings: the way back is not ready: ${word}\n`);
    // oxlint-disable-next-line no-await-in-loop
    expect(await workerSaid()).toBe(word);
    // oxlint-disable-next-line no-await-in-loop
    expect(await standing(owner)).toEqual(before);
  }
  expect(asked.some((each) => each.includes(subject))).toBe(true);
  // The key comes back within the ten minutes: the same request is carried out, once.
  await worker(NEW);
  expect(await factorStatus(owner)).toBe('removed');
});

it('without its login for it the way back is left alone, and the owner reads that it is not ready', async () => {
  const owner = await namedOwner('ozz');
  expect(await ask()).toBe('asked');
  expect(await worker({ ...NEW, DATABASE_WAY_BACK_URL: '' })).toContain('"wayBack":"no-login"');
  expect(await factorStatus(owner)).toBe('verified');
  expect(await workerSaid()).toBe('silent');
});

it('an address for it that is not whole is never tried or shown, and the endings of others go on', async () => {
  const owner = await namedOwner('pru');
  expect(await ask()).toBe('asked');
  const canary = `canary-${randomUUID()}`;
  for (const address of [
    `postgres://${LOGIN}:${canary},x@127.0.0.1:5432/made-up`,
    `postgres://${LOGIN}:${canary}@127.0.0.1:no-number/made-up`,
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one pass after another
    const subject = await leaver();
    // oxlint-disable-next-line no-await-in-loop
    const said = await worker({ ...NEW, DATABASE_WAY_BACK_URL: address });
    expect(said).toContain('endings: the way back is not ready: malformed-login\n');
    expect(said).toContain('"wayBack":"malformed-login"');
    expect(said).not.toContain(canary);
    expect(asked.some((each) => each.includes(subject))).toBe(true);
  }
  expect(await factorStatus(owner)).toBe('verified');
});

it('a call of it that hangs is ended, and the endings of others go on in the same pass', async () => {
  await namedOwner('ray');
  const subject = await leaver();
  const said = await harness.world.db.admin.transaction(async (execute) => {
    await execute('lock table ops.owner_recovery in access exclusive mode');
    return await worker(NEW);
  });
  expect(said).toContain('endings: the way back is not ready: database\n');
  expect(asked.some((each) => each.includes(subject))).toBe(true);
}, 30_000);

it('a request that ran out is never carried out later, and is not called ready until the worker came back', async () => {
  const owner = await namedOwner('quy');
  await worker(NEW);
  expect(await workerSaid()).toBe('ready');
  expect(await ask()).toBe('asked');
  await worker({});
  await age('10 minutes');
  expect(await workerSaid()).toBe('no-audit-key');
  await worker(NEW);
  expect(await factorStatus(owner)).toBe('verified');
  expect(await workerSaid()).toBe('ready');
  // It stood ready the whole time and the request ran out all the same: that is not ready.
  await query("update ops.owner_recovery_worker set ready_since = now() - interval '1 hour'");
  expect(await workerSaid()).toBe('lapsed');
});

it('a word older than five minutes, of another owner or under a key replaced since is no word', async () => {
  await namedOwner('ria');
  await worker(NEW);
  expect(await workerSaid()).toBe('ready');
  await query("update ops.owner_recovery_worker set said_at = now() - interval '6 minutes'");
  expect(await workerSaid()).toBe('silent');
  await worker(NEW);
  await namedOwner('sal');
  expect(await workerSaid()).toBe('silent');
  await worker(NEW);
  await place('main/old');
  expect(await workerSaid()).toBe('silent');
});

it('a try that fails is kept until a reset is carried out', async () => {
  const owner = await namedOwner('tam');
  expect(await ask()).toBe('asked');
  await query(
    "alter table public.factor_resets add constraint made_up_fault check (recovery_request_id is null or reset_at < '2020-01-01') not valid",
  );
  try {
    expect(await worker(NEW)).toContain('the way back is not ready: act-failed');
  } finally {
    await query('alter table public.factor_resets drop constraint made_up_fault');
  }
  expect(await factorStatus(owner)).toBe('verified');
  expect(await workerSaid()).toBe('act-failed');
  // A silent helper is said first: a reset asked for then is done by half.
  await query("update ops.owner_recovery_worker set said = 'helper-silent'");
  expect(await workerSaid()).toBe('helper-silent');
  await worker(NEW);
  expect(await factorStatus(owner)).toBe('removed');
  expect(await workerSaid()).toBe('ready');
});

it('a change of the main key leaves the old event provable, and a changed or removed event is seen', async () => {
  await namedOwner('uma');
  await place('main/old');
  expect(await ask()).toBe('asked');
  await worker(OLD);
  expect(await checked()).toMatchObject({ keyId: 'main/old', found: 'true' });
  await namedOwner('vic');
  await place('main/new');
  expect(await ask()).toBe('asked');
  await worker(NEW);
  const all = await checkOwnerResets(harness.world.db.admin, ring.ownerResetKey);
  expect(all.slice(-2)).toMatchObject([
    { keyId: 'main/old', found: 'true' },
    { keyId: 'main/new', found: 'true' },
  ]);
  const newOnly = credentialKeyring('main/new', new Map([['main/new', main.new]]));
  const without = await checkOwnerResets(harness.world.db.admin, newOnly.ownerResetKey);
  expect(without.at(-2)?.found).toBe('key-not-held');

  const old = all.at(-2)?.reset;
  const ofOld =
    '(select f.recovery_request_id::text from public.factor_resets f where f.id = $1::uuid)';
  const tamper = async (change: string) =>
    await harness.world.db.admin
      .transaction(async (execute) => {
        await execute('alter table public.audit_events disable trigger audit_append_only');
        await execute(
          `${change} where e.command = 'owner.reset_by_recovery_login' and e.operation_id = ${ofOld}`,
          [old],
        );
        const found = await checkOwnerResets({ execute }, ring.ownerResetKey);
        const [row] = (await execute(
          `select bool_and(a.hash = public.audit_event_hash(a.prev_hash, a.business_id, a.seq,
                    a.occurred_at, a.actor_id, a.command, a.operation_id, a.outcome, a.refusal_code,
                    a.subject_record_id, a.payload_digest, a.attempted, a.origin_conversation_id,
                    a.field_changes, a.served_at)) as hashes,
                  max(a.seq) = count(*) as whole
             from public.audit_events a where a.business_id = $1`,
          [harness.world.alpha],
        )) as readonly { readonly hashes: boolean; readonly whole: boolean }[];
        throw Object.assign(new Error('undone'), {
          seen: [found.find((each) => each.reset === old)?.found, row?.hashes, row?.whole],
        });
      })
      .catch((error: unknown) => (error as { readonly seen?: unknown }).seen);
  expect(await tamper("update public.audit_events e set payload_digest = repeat('0', 64)")).toEqual(
    ['false', false, true],
  );
  expect(await tamper('delete from public.audit_events e')).toEqual(['no-event', true, false]);
  // An event made to belong to no reset is said too, and its reset then has none.
  expect(await tamper("update public.audit_events e set operation_id = 'made-up'")).toEqual([
    'no-event',
    false,
    true,
  ]);
  const orphan = await harness.world.db.admin
    .transaction(async (execute) => {
      await execute('delete from public.factor_resets where id = $1::uuid', [old]);
      throw Object.assign(new Error('undone'), {
        seen: await checkOwnerResets({ execute }, ring.ownerResetKey),
      });
    })
    .catch((error: unknown) => (error as { readonly seen?: unknown }).seen);
  expect(orphan).toContainEqual({ reset: null, keyId: null, found: 'no-reset' });
});

it('the request and the key on a reset row never change, and neither stands without the other', async () => {
  await namedOwner('wes');
  expect(await ask()).toBe('asked');
  await worker(NEW);
  for (const change of [
    "recovery_audit_key_id = 'main/old'",
    'recovery_request_id = null, recovery_audit_key_id = null',
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one try after another
    await expect(
      query(`update public.factor_resets set ${change} where recovery_request_id is not null`),
    ).rejects.toMatchObject({ code: '55000' });
  }
  await expect(
    query(
      `insert into public.factor_resets (business_id, person_id, login_id, reset_by_actor_id,
         provider_factor_id, recovery_audit_key_id)
       select business_id, person_id, login_id, reset_by_actor_id, 'made-up', 'main/new'
         from public.factor_resets limit 1`,
    ),
  ).rejects.toMatchObject({ code: '23514' });
});
