// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: Give staff access (access.grant_preset, #2559): the six staff keys land together as business-wide root grants or none do, each revokes alone, twice is once, a caller who may not give a key alone is refused it, and another business's person, a client-side member and a made-up id are refused alike with nothing written in either business
//
// #2559: "Give staff access" on Settings ▸ Access. One command,
// `access.grant_preset` with `preset: 'staff'`, gives a teammate the six
// ordinary grants a staff member works with, each over the whole business and
// each its own grant that revokes alone: task:read, task:write, time:write,
// task:comment, person:read and docs:read (register 16, widened by 28). It is
// `access:manage`'s, never an agent's, under the same access lock and the same
// per-key path as `access.grant`, so a caller who could not give one key alone
// cannot give it through the preset. The six land together or not at all.
//
// Ada is alpha's owner; Mia holds the task keys and nothing else; Tia is a
// teammate with no grant. Bea is bravo's, holding `access:manage` there.
// Every name below is made up.

import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import { tokenFor } from '../acceptance/cast.ts';
import { enrol, grantTo, type Member } from '../commands/fixture.ts';
import {
  as,
  createClient,
  detailOf,
  give,
  harness,
  outcome,
  previewOf,
  revoke,
  rowsOf,
  tia,
  useClientsWorld,
} from './c32-clients-world.ts';

useClientsWorld();

const STAFF = [
  'task:read',
  'task:write',
  'time:write',
  'task:comment',
  'person:read',
  'docs:read',
] as const;

const applyPreset = async (
  holderId: unknown,
  token: string = harness.world.ada.token,
  preset: unknown = 'staff',
  key = 'alpha',
) => await as('/access/grant_preset', { operationId: randomUUID(), holderId, preset }, token, key);

/** A new teammate of alpha with no grant. */
const teammate = async (name: string): Promise<Member> =>
  await enrol(harness.world.db.app, harness.world.alpha, `${name}-${randomUUID().slice(0, 6)}`);

/** Each live grant the person holds, as `key@scope` with how many rows carry it. */
const liveGrants = async (personId: string, businessId: string = harness.world.alpha) =>
  await harness.world.db.app.withBusiness(
    businessId,
    async (tx) =>
      await tx.query<{ readonly key: string; readonly n: number }>(
        `select collection || ':' || action || '@' || scope_kind as key, count(*)::int as n
           from public.grants
          where subject_kind = 'person' and subject_id = $1::uuid and revoked_at is null
          group by 1 order by 1`,
        [personId],
      ),
  );

const exactlyOnce = (keys: readonly string[]) =>
  keys
    .map((key) => ({ key: `${key}@business`, n: 1 }))
    .toSorted((a, b) => a.key.localeCompare(b.key));

async function ownerGivesSix(): Promise<void> {
  const bravoBefore = await rowsOf(harness.world.bravo);
  const auditedBefore = await presetAudits();
  const answer = await applyPreset(tia.personId);
  expect(outcome(answer)).toEqual({ status: 200, code: 'ok' });
  const grantIds = detailOf(answer)['grantIds'] as string[];
  expect(grantIds).toHaveLength(6);
  expect(new Set(grantIds).size).toBe(6);

  expect(await liveGrants(tia.personId)).toEqual(exactlyOnce(STAFF));
  const preview = await previewOf(tia.personId);
  expect(
    (preview.permissions as { collection: string; action: string; scope: unknown }[])
      .map((each) => `${each.collection}:${each.action}`)
      .toSorted(),
  ).toEqual([...STAFF].toSorted());

  // One command, one applied audit event, in alpha, against Ada.
  expect(await presetAudits()).toBe(auditedBefore + 1);
  expect(await rowsOf(harness.world.bravo)).toEqual(bravoBefore);

  // Each is an ordinary grant: one revoked ends that one alone.
  expect((await revoke(grantIds[0])).code).toBe('ok');
  expect(await liveGrants(tia.personId)).toHaveLength(5);
  // Given again, only the revoked one is new; the five live ones are kept.
  const again = await applyPreset(tia.personId);
  expect(outcome(again)).toEqual({ status: 200, code: 'ok' });
  const second = detailOf(again)['grantIds'] as string[];
  expect(second.slice(1)).toEqual(grantIds.slice(1));
  expect(second[0]).not.toBe(grantIds[0]);
  expect(await liveGrants(tia.personId)).toEqual(exactlyOnce(STAFF));
}

async function partlyHeldEndsOnce(): Promise<void> {
  const uma = await teammate('uma');
  const held = await give({ holderId: uma.personId, collection: 'task', action: 'read' });
  const heldTime = await give({ holderId: uma.personId, collection: 'time', action: 'write' });
  const answer = await applyPreset(uma.personId);
  expect(outcome(answer)).toEqual({ status: 200, code: 'ok' });
  const grantIds = detailOf(answer)['grantIds'] as string[];
  expect(grantIds).toContain(detailOf(held)['grantId']);
  expect(grantIds).toContain(detailOf(heldTime)['grantId']);
  expect(await liveGrants(uma.personId)).toEqual(exactlyOnce(STAFF));
  // Twice is once.
  const twice = await applyPreset(uma.personId);
  expect(detailOf(twice)['grantIds']).toEqual(grantIds);
  expect(await liveGrants(uma.personId)).toEqual(exactlyOnce(STAFF));
}

async function nonManagerRefused(): Promise<void> {
  const vic = await teammate('vic');
  const clientId = await createClient(`Preset Clinic ${randomUUID().slice(0, 6)}`);
  // Cara manages access on one client only: no single business-wide grant is hers to give.
  const cara = await teammate('cara');
  await harness.world.db.app.withBusiness(harness.world.alpha, async (tx) => {
    await grantTo(tx, cara, 'manage', { kind: 'party', id: clientId }, false, 'access');
  });
  const caraToken = await tokenFor(cara.presented.subject);
  const before = await rowsOf(harness.world.alpha);
  for (const token of [harness.world.mia.token, harness.world.noah.token, caraToken]) {
    // oxlint-disable-next-line no-await-in-loop
    const single = await give(
      { holderId: vic.personId, collection: 'task', action: 'read' },
      token,
    );
    // oxlint-disable-next-line no-await-in-loop
    const preset = await applyPreset(vic.personId, token);
    expect(outcome(single)).toEqual({ status: 403, code: 'SCOPE_NOT_GRANTED' });
    expect(outcome(preset)).toEqual(outcome(single));
  }
  // An agent never gives access, under any delegation.
  const byAgent = await harness.asAgent('access.grant_preset', {
    holderId: vic.personId,
    preset: 'staff',
  });
  expect(byAgent.status).toBe(403);
  expect(await rowsOf(harness.world.alpha)).toEqual(before);
}

async function foreignRefusedAlike(): Promise<void> {
  const vic = await teammate('vic');
  const clientMember = await teammate('client-side');
  await harness.world.db.admin.execute(
    `update public.memberships set role_key = 'client' where person_id = $1`,
    [clientMember.personId],
  );
  const alphaBefore = await rowsOf(harness.world.alpha);
  const bravoBefore = await rowsOf(harness.world.bravo);
  const madeUp = await applyPreset(randomUUID());
  expect(outcome(madeUp)).toEqual({ status: 404, code: 'NOT_FOUND' });
  expect(madeUp.body['names']).toEqual(['holderId']);
  for (const holderId of [harness.world.bea.personId, clientMember.personId]) {
    // oxlint-disable-next-line no-await-in-loop
    const answer = await applyPreset(holderId);
    expect(outcome(answer)).toEqual(outcome(madeUp));
    expect(answer.body['names']).toEqual(madeUp.body['names']);
    expect(answer.body['fixes']).toEqual(madeUp.body['fixes']);
  }
  // Bea, from bravo, cannot reach alpha's teammate through her own business.
  const fromBravo = await applyPreset(vic.personId, harness.world.bea.token, 'staff', 'bravo');
  expect(outcome(fromBravo)).toEqual({ status: 404, code: 'NOT_FOUND' });
  for (const preset of ['admin', 'Staff', '', 7, null]) {
    // oxlint-disable-next-line no-await-in-loop
    const answer = await applyPreset(vic.personId, harness.world.ada.token, preset);
    expect(outcome(answer)).toEqual({ status: 422, code: 'FIELD_VALUE_INVALID' });
    expect(answer.body['names']).toEqual(['preset']);
  }
  expect(await rowsOf(harness.world.alpha)).toEqual(alphaBefore);
  expect(await rowsOf(harness.world.bravo)).toEqual(bravoBefore);
}

async function allOrNothing(): Promise<void> {
  const wes = await teammate('wes');
  // A planted fault: the first of the six written ends Wes's membership, so
  // the second finds no active member and is refused part-way through.
  await harness.world.db.admin.execute(
    `create function public.test_preset_fault() returns trigger
       language plpgsql security definer set search_path = public as $$
     begin
       if new.subject_id = '${wes.personId}'::uuid then
         update public.memberships set active = false, ended_at = now() where person_id = new.subject_id;
       end if;
       return new;
     end $$`,
  );
  await harness.world.db.admin.execute(
    `create trigger test_preset_fault after insert on public.grants
       for each row execute function public.test_preset_fault()`,
  );
  try {
    const before = await rowsOf(harness.world.alpha);
    const answer = await applyPreset(wes.personId);
    expect(outcome(answer)).toEqual({ status: 404, code: 'NOT_FOUND' });
    expect(await liveGrants(wes.personId)).toEqual([]);
    expect(await rowsOf(harness.world.alpha)).toEqual(before);
  } finally {
    await harness.world.db.admin.execute('drop trigger test_preset_fault on public.grants');
    await harness.world.db.admin.execute('drop function public.test_preset_fault()');
  }
  // Without the fault, the same act gives all six.
  expect(outcome(await applyPreset(wes.personId))).toEqual({ status: 200, code: 'ok' });
  expect(await liveGrants(wes.personId)).toEqual(exactlyOnce(STAFF));
}

describe.skipIf(serverUrl === undefined)('Give staff access', () => {
  it(
    'an owner gives a teammate the six grants in one audited command, each revoking alone, and bravo is untouched',
    ownerGivesSix,
  );
  it(
    'a teammate already holding some of the keys ends with each exactly once, keeping the grants they had',
    partlyHeldEndsOnce,
  );
  it(
    'a caller who may not give one of the keys alone is refused the preset, and nothing is written',
    nonManagerRefused,
  );
  it(
    'a person of another business, a client-side member, a made-up id and an unknown preset are refused alike, with nothing written',
    foreignRefusedAlike,
  );
  it(
    'the six land together or not at all: a teammate whose access ends part-way through gets none of them',
    allOrNothing,
  );
});

/** How many applied `access.grant_preset` audit events alpha holds against Ada. */
async function presetAudits(): Promise<number> {
  const rows = await harness.world.db.app.withBusiness(
    harness.world.alpha,
    async (tx) =>
      await tx.query<{ readonly n: number }>(
        `select count(*)::int as n from public.audit_events
          where actor_id = $1 and outcome = 'applied' and command = 'access.grant_preset'`,
        [harness.world.ada.actorId],
      ),
  );
  return rows[0]?.n ?? 0;
}
