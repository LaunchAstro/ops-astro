// SPDX-License-Identifier: AGPL-3.0-only
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it as vitestIt } from 'vitest';
import { credentialKeyring } from '../../packages/core-records/src/authority/credential-keys.ts';
import {
  checkDelegatedAuthority,
  mintDelegation,
} from '../../packages/core-records/src/authority/delegations.ts';
import { revokeGrant } from '../../packages/core-records/src/authority/grants.ts';
import { launchPurpose } from '../../packages/core-records/src/authority/launches.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import {
  clientTask,
  clientTaskWorld,
  personSubjects,
  scopedMember,
  scopeRequest,
  type ClientTaskWorld,
} from './client-task-scope-world.ts';
import { asOwner } from '../support/as-owner.ts';

const serverUrl = databaseUrlFromEnvironment();
const it = serverUrl === undefined ? vitestIt.skip : vitestIt;
let w: ClientTaskWorld;
beforeAll(async () => {
  if (serverUrl !== undefined) w = await clientTaskWorld('clientdelegation');
}, 180_000);
afterAll(async () => await w?.db.drop());

it.each(['revoked grant', 'ended membership', 'moved client'] as const)(
  'a client task delegation narrows after its %s',
  async (lost) => {
    const { member, grant } = await scopedMember(w);
    const task = await clientTask(w, w.client);
    const delegation = await w.db.app.withBusiness(w.alpha, async (tx) => {
      const agent = randomUUID();
      await asOwner(
        tx,
        "insert into public.actors (business_id, id, kind) values ($1, $2, 'agent')",
        [w.alpha, agent],
      );
      const minted = await mintDelegation(
        tx,
        {
          agentActorId: agent,
          delegatePersonId: member.personId,
          mintedByActorId: member.actorId,
          // Only a launch rests on its launcher's reach to one task, and it is named so (#3697).
          purpose: launchPurpose(task),
          collections: ['task'],
          actions: ['read'],
          purposeScope: { kind: 'record', id: task },
          expiresAt: new Date(Date.now() + 60_000),
          holders: personSubjects(member),
        },
        { ok: true, keys: credentialKeyring('proof', new Map([['proof', randomBytes(32)]])) },
      );
      expect(minted.ok).toBe(true);
      if (!minted.ok) throw new Error(`delegation refused ${minted.refusal.code}`);
      expect(
        (await checkDelegatedAuthority(tx, minted.value.delegation, scopeRequest(task))).ok,
      ).toBe(true);
      return minted.value.delegation;
    });
    if (lost === 'revoked grant')
      await w.db.app.withBusiness(w.alpha, async (tx) => await revokeGrant(tx, grant));
    else if (lost === 'ended membership')
      await w.db.admin.execute(
        'update public.memberships set active = false, ended_at = now() where person_id = $1',
        [member.personId],
      );
    else
      await w.db.admin.execute(
        "update public.records set data = jsonb_set(data, '{client}', to_jsonb($2::text)) where id = $1",
        [task, w.other],
      );
    const after = await w.db.app.withBusiness(
      w.alpha,
      async (tx) => await checkDelegatedAuthority(tx, delegation, scopeRequest(task)),
    );
    expect(after).toMatchObject({ ok: false, refusal: { code: 'DELEGATION_NARROWED' } });
  },
);
