// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite conformance isolation: The agent-login tool owns a loopback provider and proves missing deployment audit keys refuse before any provider or act write.
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  credentialKeyring,
  withCredentialKeys,
} from '../../packages/core-records/src/authority/credential-keys.ts';
import { payloadDigest } from '../../packages/core-digest/src/index.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { actsOf, agentOf, makeArgs, makeWorld, runAct, type World } from './agent-login.fixture.ts';
import { providerUsers } from './agent-login-provider.fixture.ts';

await import(new URL('../support/pooler-at-loopback.mjs', import.meta.url).href);
Reflect.set(globalThis, Symbol.for('ops-astro.test.plaintext-at-loopback'), true);
const serverUrl = databaseUrlFromEnvironment();
const users = providerUsers();

// oxlint-disable-next-line max-lines-per-function -- one provider fixture across refused and admitted key settings
describe.skipIf(serverUrl === undefined)('agent login deployment audit keys', () => {
  let world: World;
  beforeAll(async () => {
    world = await makeWorld(serverUrl ?? '', users.handle);
    users.world = world;
  }, 180_000);
  afterAll(async () => {
    await world?.close();
  });

  it.each(['', 'malformed'])(
    'refuses %j key settings before any provider or act write',
    async (keys) => {
      const agent = await agentOf(world);
      const file = join(world.env['OPS_ASTRO_DEPLOYMENTS'] ?? '', 'must-not-create-keys.json');
      const calls = world.provider.calls.length;
      const answer = await runAct(world, {
        args: makeArgs(agent),
        env: {
          DELEGATION_CREDENTIAL_KEY_ID: keys === '' ? '' : 'deployment',
          DELEGATION_CREDENTIAL_KEYS: keys,
          DELEGATION_CREDENTIAL_KEY_FILE: file,
        },
      });
      expect(answer.status).toBe(1);
      expect(answer.printed).toContain('DELEGATION_CREDENTIAL');
      expect(world.provider.calls).toHaveLength(calls);
      expect(await actsOf(world, agent)).toEqual([]);
      expect(existsSync(file)).toBe(false);
    },
  );

  it('keys the probe audit with the explicit deployment ring without an inherited scope', async () => {
    const agent = await agentOf(world);
    const key = randomBytes(32);
    const ring = credentialKeyring('deployment', new Map([['deployment', key]]));
    const answer = await withCredentialKeys({ ok: false, problem: 'no ambient keys' }, () =>
      runAct(world, {
        args: makeArgs(agent),
        env: {
          DELEGATION_CREDENTIAL_KEY_ID: 'deployment',
          DELEGATION_CREDENTIAL_KEYS: `deployment:${key.toString('base64url')}`,
        },
      }),
    );
    expect(answer.status).toBe(0);
    const rows = await world.db.admin.execute<{ payload_digest: string }>(
      `select payload_digest from public.audit_events where business_id = $1 and actor_id = $2 and command = 'task.queue'`,
      [world.alpha, agent],
    );
    expect(rows).toEqual([
      {
        payload_digest: ring.auditMac(
          world.alpha,
          agent,
          'task.queue',
          payloadDigest({ command: 'task.queue' }),
        ),
      },
    ]);
  });

  it('can still stop an agent when the deployment audit keys are unavailable', async () => {
    const agent = await agentOf(world);
    expect((await runAct(world, { args: makeArgs(agent) })).status).toBe(0);
    const answer = await runAct(world, {
      args: ['stop', '--agent', agent],
      env: { DELEGATION_CREDENTIAL_KEY_ID: '', DELEGATION_CREDENTIAL_KEYS: '' },
    });
    expect(answer.status).toBe(0);
    expect(answer.printed).toContain('stopped');
  });
});
