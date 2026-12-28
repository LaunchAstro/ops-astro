// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: #1837 credential.list: a holder of credential:write lists their own unrevoked, unexpired agent credentials and a holder of access:manage every person's, never the secret or its digest; another person, another business, a client and an agent are refused or see none, and a revoked or expired one leaves the list
//
// #1837: `credential.list`, the agent credentials Settings ▸ Access lists so
// one made earlier can be revoked there, through the real API. A holder of
// `credential:write` sees their own unrevoked, unexpired credentials (purpose,
// scope, expiry; never the secret, its digest or the key it was derived
// under); a holder of `access:manage`, `credential:write` or not, sees and
// revokes every person's. Crossings,
// statuses checked: another person in the business, another business, a
// client of the business, and an agent acting on its person's behalf. A
// credential revoked from the list leaves it. The world is
// `api-2-agent-credential-world.ts`.

import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { revokeGrant, type Action } from '../../packages/core-records/src/index.ts';
import { addClient, grantTo, WHOLE_BUSINESS, type Member } from '../commands/fixture.ts';
import {
  agentPath,
  bearer,
  call,
  personPath,
  serverUrl,
  type Answer,
} from '../acceptance/world.ts';
import {
  CANARY,
  clientToken,
  credential,
  DAY_MS,
  detailOf,
  digestOf,
  harness,
  issue,
  issueBody,
  openWorld,
  revoke,
} from './api-2-agent-credential-world.ts';

if (serverUrl === undefined) {
  console.warn('api/api-2-agent-credential-list: DATABASE_URL is unset, so nothing below ran.');
}

openWorld();

const member = (caller: unknown): Member => caller as Member;

const list = async (token: string, businessKey = 'alpha'): Promise<Answer> =>
  await call(harness.world.api, personPath(businessKey, '/credential/list'), {}, bearer(token));

const listed = (answer: Answer): readonly Record<string, unknown>[] =>
  (answer.body['credentials'] ?? []) as readonly Record<string, unknown>[];

const idsOf = (answer: Answer): readonly unknown[] =>
  listed(answer).map((one) => one['credentialId']);

/** An issue by `token`, answering its id and its secret. */
async function made(
  token: string,
  overrides: Readonly<Record<string, unknown>> = {},
): Promise<{ readonly id: string; readonly secret: string; readonly purpose: string }> {
  const body = issueBody(overrides);
  const answer = await issue(body, token);
  expect(answer.status).toBe(200);
  const detail = detailOf(answer);
  return {
    id: String(detail['credentialId']),
    secret: String(detail['credential']),
    purpose: String(body['purpose']),
  };
}

describe.skipIf(serverUrl === undefined)('the agent credentials Access lists, and whose', () => {
  it('a holder of credential:write lists their own, with purpose, scope and expiry, never the secret or its digest', async () => {
    const own = await made(harness.world.noah.token);
    const adas = await made(harness.world.ada.token, { purpose: `${CANARY} Ada's own` });
    const answer = await list(harness.world.noah.token);
    expect(answer.status).toBe(200);
    const mine = listed(answer).find((one) => one['credentialId'] === own.id);
    expect(mine).toMatchObject({
      purpose: own.purpose,
      scope: [
        { collection: 'task', action: 'read' },
        { collection: 'task', action: 'write' },
      ],
      person: { personId: harness.world.noah.personId },
    });
    expect(Date.parse(String(mine?.['expiresAt']))).toBeGreaterThan(Date.now() + 29 * DAY_MS);
    expect(Object.keys(mine ?? {}).toSorted()).toEqual(
      ['credentialId', 'expiresAt', 'issuedAt', 'person', 'purpose', 'scope'].toSorted(),
    );
    // Another person's is not shown to a caller without access:manage.
    expect(idsOf(answer)).not.toContain(adas.id);
    expect(answer.text).not.toContain(CANARY);
    expect(answer.text).not.toContain(own.secret);
    expect(answer.text).not.toContain(digestOf(own.secret));
  });

  it('a holder of access:manage lists every person’s, each naming whose it is', async () => {
    const noahs = await made(harness.world.noah.token);
    const adas = await made(harness.world.ada.token);
    const answer = await list(harness.world.ada.token);
    expect(answer.status).toBe(200);
    expect(idsOf(answer)).toEqual(expect.arrayContaining([noahs.id, adas.id]));
    const noahsRow = listed(answer).find((one) => one['credentialId'] === noahs.id);
    expect(noahsRow?.['person']).toMatchObject({ personId: harness.world.noah.personId });
    expect(answer.text).not.toContain(noahs.secret);
    expect(answer.text).not.toContain(digestOf(adas.secret));
  });
});

describe.skipIf(serverUrl === undefined)('the crossings Access’s list refuses', () => {
  it('another business lists none of this one’s, and this business’s owner is refused there', async () => {
    const adas = await made(harness.world.ada.token, { purpose: `${CANARY} alpha only` });
    const bravo = await list(harness.world.bea.token, 'bravo');
    expect(bravo.status).toBe(200);
    expect(idsOf(bravo)).not.toContain(adas.id);
    expect(bravo.text).not.toContain(CANARY);
    const crossed = await list(harness.world.ada.token, 'bravo');
    expect(crossed.status).toBeGreaterThanOrEqual(400);
    expect(crossed.text).not.toContain(adas.id);
    expect(crossed.text).not.toContain(CANARY);
  });

  it('a person without credential:write, a client and an agent are refused, naming no credential', async () => {
    const adas = await made(harness.world.ada.token, { purpose: `${CANARY} not theirs` });
    const mia = await list(harness.world.mia.token);
    expect(mia.status).toBe(403);
    const client = await list(clientToken);
    expect(client.status).toBeGreaterThanOrEqual(400);
    const agent = await call(
      harness.world.api,
      agentPath('alpha', '/credential/list'),
      {},
      bearer(credential),
    );
    expect(agent.status).toBeGreaterThanOrEqual(400);
    for (const refused of [mia, client, agent]) {
      expect(refused.text).not.toContain(adas.id);
      expect(refused.text).not.toContain(CANARY);
    }
  });
});

describe.skipIf(serverUrl === undefined)('a credential revoked or expired leaves the list', () => {
  it('a credential revoked from the list, by its id, leaves it; so does one past its expiry', async () => {
    const noahs = await made(harness.world.noah.token);
    const soon = await made(harness.world.noah.token, {
      expiresAt: new Date(Date.now() + 2000).toISOString(),
    });
    const before = await list(harness.world.ada.token);
    expect(idsOf(before)).toEqual(expect.arrayContaining([noahs.id, soon.id]));
    expect((await revoke(noahs.id, harness.world.ada.token)).status).toBe(200);
    await new Promise((resolve) => {
      setTimeout(resolve, 2500);
    });
    const after = await list(harness.world.ada.token);
    expect(after.status).toBe(200);
    expect(idsOf(after)).not.toContain(noahs.id);
    expect(idsOf(after)).not.toContain(soon.id);
    expect(idsOf(await list(harness.world.noah.token))).not.toContain(noahs.id);
  });
});

describe.skipIf(serverUrl === undefined)(
  'a holder of access:manage without credential:write',
  () => {
    it('lists every person’s credentials and revokes another person’s from the list', async () => {
      const noahs = await made(harness.world.noah.token);
      const adas = await made(harness.world.ada.token);
      const grantId = await grantMia('manage', WHOLE_BUSINESS, 'access');
      try {
        const answer = await list(harness.world.mia.token);
        expect(answer.status).toBe(200);
        expect(idsOf(answer)).toEqual(expect.arrayContaining([noahs.id, adas.id]));
        expect(answer.text).not.toContain(noahs.secret);
        expect((await revoke(noahs.id, harness.world.mia.token)).status).toBe(200);
        expect(idsOf(await list(harness.world.mia.token))).not.toContain(noahs.id);
        expect(idsOf(await list(harness.world.noah.token))).not.toContain(noahs.id);
      } finally {
        await endGrant(grantId);
      }
    });

    it('a credential:write grant over one client opens neither the list nor a revocation', async () => {
      const noahs = await made(harness.world.noah.token, { purpose: `${CANARY} client-scoped` });
      const clientId = randomUUID();
      await addClient(
        harness.world.db.app,
        harness.world.alpha,
        clientId,
        member(harness.world.ada),
      );
      const grantId = await grantMia('write', { kind: 'party', id: clientId }, 'credential');
      try {
        const answer = await list(harness.world.mia.token);
        expect(answer.status).toBe(403);
        expect(answer.text).not.toContain(noahs.id);
        expect(answer.text).not.toContain(CANARY);
        expect((await revoke(noahs.id, harness.world.mia.token)).status).toBeGreaterThanOrEqual(
          400,
        );
        expect(idsOf(await list(harness.world.noah.token))).toContain(noahs.id);
      } finally {
        await endGrant(grantId);
      }
    });
  },
);

/** A grant to Mia, who holds task keys only, ended by `endGrant` when its case is done. */
async function grantMia(
  action: Action,
  scope: Parameters<typeof grantTo>[3],
  collection: string,
): Promise<string> {
  return await harness.world.db.app.withBusiness(
    harness.world.alpha,
    async (tx) => await grantTo(tx, member(harness.world.mia), action, scope, false, collection),
  );
}

async function endGrant(grantId: string): Promise<void> {
  await harness.world.db.app.withBusiness(harness.world.alpha, async (tx) => {
    await revokeGrant(tx, grantId);
  });
}
