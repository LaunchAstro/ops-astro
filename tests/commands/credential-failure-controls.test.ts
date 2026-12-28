// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite conformance: credential failures are recorded once after retry, within current standing, without sealed values or secondary fault messages

import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, expect, it as vitestIt, vi } from 'vitest';
import { auditPayloadDigest } from '../../packages/core-commands/src/commands/audit-digest.ts';
import { executeCredentialCommand } from '../../packages/core-commands/src/commands/credential-envelope.ts';
import { payloadDigest } from '../../packages/core-digest/src/index.ts';
import {
  comparablePayload,
  requestDigest,
} from '../../packages/core-commands/src/commands/payload.ts';
import {
  lockAgentCredential,
  revokeAgentCredential,
} from '../../packages/core-records/src/index.ts';
import { delegationCredentialKeys } from '../../packages/core-runtime/src/index.ts';
import { createWorld, serverUrl, type World } from '../acceptance/world.ts';
import { detailOf, issueAs, issueBody, issuerIn } from '../authority/agent-credential-issuer.ts';
import {
  failingDatabase,
  insertsAudit,
  insertsRecords,
  WriteFailed,
} from './credential-failure-fixture.ts';

const it = serverUrl === undefined ? vitestIt.skip : vitestIt;
let world: World;
beforeAll(async () => {
  if (serverUrl !== undefined) world = await createWorld('credfailurecontrols');
}, 120_000);
afterAll(async () => {
  await world?.close();
});
afterEach(() => {
  vi.restoreAllMocks();
});

async function issued() {
  const issuer = await issuerIn(world);
  const detail = detailOf(await issueAs(world, issuer, issueBody()));
  return { issuer, detail, call: { credential: String(detail['credential']), now: new Date() } };
}

const request = () => ({
  command: 'task.create' as const,
  operationId: randomUUID(),
  fields: { title: `private-${randomUUID()}` },
});
const auditFor = (operationId: string) =>
  world.db.admin.execute<{
    readonly actor_id: string;
    readonly outcome: string;
    readonly payload_digest: string;
  }>('select * from public.audit_events where operation_id = $1', [operationId]);

it('an exhausted credential retry records exactly one agent-attributed failure and keeps no task', async () => {
  const { call, detail } = await issued();
  const body = request();
  const fault = new WriteFailed('40P01');
  let tries = 0;
  const db = failingDatabase(world.db.app, (text) => {
    if (!insertsRecords(text)) return;
    tries += 1;
    return fault;
  });
  const answer = await executeCredentialCommand(db, world.alpha, call, body).catch(
    (error: unknown) => error,
  );
  expect(answer === fault).toBe(true);
  expect(tries).toBe(2);
  const events = await auditFor(body.operationId);
  expect(events.map(({ actor_id, outcome }) => ({ actor_id, outcome }))).toEqual([
    { actor_id: detail['agentActorId'], outcome: 'failed' },
  ]);
  const operations = await world.db.admin.execute(
    'select 1 from public.operations where operation_id = $1',
    [body.operationId],
  );
  const tasks = await world.db.admin.execute(
    'select 1 from public.records where business_id = $1 and data::text like $2',
    [world.alpha, `%${body.fields.title}%`],
  );
  expect({ operations, tasks }).toEqual({ operations: [], tasks: [] });
  expect(JSON.stringify(events).includes(body.fields.title)).toBe(false);
  expect(JSON.stringify(events).includes(call.credential)).toBe(false);
});

it('a credential retry that succeeds records applied only', async () => {
  const { call } = await issued();
  const body = request();
  let tries = 0;
  const db = failingDatabase(world.db.app, (text) => {
    if (!insertsRecords(text)) return;
    tries += 1;
    return tries === 1 ? new WriteFailed('40P01') : undefined;
  });
  const answer = await executeCredentialCommand(db, world.alpha, call, body);
  expect('code' in answer).toBe(false);
  expect(tries).toBe(2);
  expect((await auditFor(body.operationId)).map((event) => event.outcome)).toEqual(['applied']);
});

it.each(['revoked', 'ended issuer'])(
  'a credential with %s between rollback and failure recording leaves no failed event',
  async (change) => {
    const { call, detail, issuer } = await issued();
    const body = request();
    const fault = new WriteFailed();
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => null);
    const db = failingDatabase(
      world.db.app,
      (text) => (insertsRecords(text) ? fault : undefined),
      async () => {
        await world.db.app.withBusiness(world.alpha, async (tx) => {
          if (change === 'ended issuer') {
            await tx.query(
              'update public.memberships set active = false, ended_at = now() where business_id = $1 and person_id = $2',
              [tx.businessId, issuer.personId],
            );
            return;
          }
          const held = await lockAgentCredential(tx, String(detail['credentialId']));
          if (held === undefined) throw new Error('fixture credential absent');
          await revokeAgentCredential(tx, held, issuer.actorId);
        });
      },
    );
    const answer = await executeCredentialCommand(db, world.alpha, call, body).catch(
      (error: unknown) => error,
    );
    expect(answer === fault).toBe(true);
    expect(await auditFor(body.operationId)).toEqual([]);
    expect(warning).not.toHaveBeenCalled();
  },
);

it('a failed credential read records no failed write event', async () => {
  const { call } = await issued();
  const fault = new WriteFailed();
  const db = failingDatabase(world.db.app, (text) =>
    text.includes('public.grants') ? fault : undefined,
  );
  const answer = await executeCredentialCommand(db, world.alpha, call, {
    command: 'session.capabilities',
  }).catch((error: unknown) => error);
  expect(answer === fault).toBe(true);
  const events = await world.db.admin.execute(
    "select 1 from public.audit_events where business_id = $1 and command = 'session.capabilities' and outcome = 'failed'",
    [world.alpha],
  );
  expect(events).toEqual([]);
});

it('a secondary audit fault preserves the original fault and logs no caller values', async () => {
  const { call } = await issued();
  const body = request();
  const fault = new WriteFailed('XX000', call.credential);
  const secondary = new WriteFailed('XX001', body.fields.title);
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => null);
  const db = failingDatabase(world.db.app, (text) =>
    insertsRecords(text) ? fault : insertsAudit(text) ? secondary : undefined,
  );
  const answer = await executeCredentialCommand(db, world.alpha, call, body).catch(
    (error: unknown) => error,
  );
  expect(answer === fault).toBe(true);
  expect(warning).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(warning.mock.calls).includes(call.credential)).toBe(false);
  expect(JSON.stringify(warning.mock.calls).includes(body.fields.title)).toBe(false);
  expect(await auditFor(body.operationId)).toEqual([]);
});

it('a failed refusal of a sealed credential request keeps a keyed digest and no value', async () => {
  const { call, detail } = await issued();
  const body = {
    command: 'secret.set' as const,
    operationId: randomUUID(),
    value: `private-${randomUUID()}`,
  };
  let audits = 0;
  const fault = new WriteFailed();
  const db = failingDatabase(world.db.app, (text) => {
    if (!insertsAudit(text)) return;
    audits += 1;
    return audits === 1 ? fault : undefined;
  });
  const answer = await executeCredentialCommand(db, world.alpha, call, body).catch(
    (error: unknown) => error,
  );
  expect(answer === fault).toBe(true);
  const events = await auditFor(body.operationId);
  expect(events.map((event) => event.outcome)).toEqual(['failed']);
  expect(events[0]?.payload_digest === payloadDigest(comparablePayload(body))).toBe(false);
  expect(events[0]?.payload_digest).toMatch(/^[a-f0-9]{64}$/u);
  const expected = requestDigest(
    { businessId: world.alpha, actorId: String(detail['agentActorId']) },
    body,
    delegationCredentialKeys(),
  );
  expect(expected.unkeyed).toBe(false);
  const keyed = auditPayloadDigest(world.alpha, {
    actorId: String(detail['agentActorId']),
    command: body.command,
    outcome: 'failed',
    payloadDigest: expected.digest,
  });
  expect(events[0]?.payload_digest === keyed).toBe(true);
  expect(events[0]?.payload_digest === expected.digest).toBe(false);
  expect(JSON.stringify(events).includes(body.value)).toBe(false);
  expect(JSON.stringify(events).includes(call.credential)).toBe(false);
});

it('a credential from another business records no failed write in either business', async () => {
  const { call } = await issued();
  const body = request();
  const fault = new WriteFailed();
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => null);
  let resolutions = 0;
  let refusalWrites = 0;
  const db = failingDatabase(world.db.app, (text) => {
    if (text.includes('from public.agent_credentials c')) resolutions += 1;
    if (!/insert\s+into\s+(?:public\.)?authentication_attempts\b/iu.test(text)) return;
    refusalWrites += 1;
    return fault;
  });
  const answer = await executeCredentialCommand(db, world.bravo, call, body).catch(
    (error: unknown) => error,
  );
  expect(answer === fault).toBe(true);
  expect(refusalWrites).toBe(1);
  expect(resolutions).toBe(2);
  expect(await auditFor(body.operationId)).toEqual([]);
  expect(warning).not.toHaveBeenCalled();
});
