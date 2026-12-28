// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: Separate real database connections prove parallel readers and both permission-withdrawal lock orderings.

import { describe, expect, it } from 'vitest';
import {
  holdClientModelUse,
  writeClientPrivacy,
} from '../../packages/core-records/src/clients/privacy.ts';
import { latch } from './enrolment-accept-world.ts';
import { act, twoConnections, within } from './c39-c-race-world.ts';
import { waitingOn } from './c39-c-pause-world.ts';
import {
  assessCloudProviders,
  choose,
  clientWithLogin,
  codeOf,
  noDatabase,
  permission,
  useClientLoginWorld,
  w,
} from './client-ai-permission-world.ts';

const OFF = { modelEgress: false, providers: [], handlesHealth: false, noAgentEdits: false };

async function readersBeforeWithdrawal(): Promise<void> {
  const at = await clientWithLogin();
  await assessCloudProviders();
  expect(codeOf(await choose(at, true))).toBe('applied');
  await twoConnections(async (a, b) => {
    const release = latch();
    const ready = latch();
    let pid = 0;
    const first = a.withBusiness(at.business, async (tx) => {
      expect(await holdClientModelUse(tx, at.clientId, 'claude')).toEqual({ ok: true });
      const [me] = await tx.query<{ pid: number }>('select pg_backend_pid() as pid');
      pid = me?.pid ?? 0;
      ready.open();
      await release.opened;
      return 'synthetic bounded content';
    });
    try {
      await within(ready.opened, 'first reader holds permission');
      expect(
        await within(
          b.withBusiness(
            at.business,
            async (tx) => await holdClientModelUse(tx, at.clientId, 'chatgpt'),
          ),
          'second reader alongside first',
        ),
      ).toEqual({ ok: true });
      const withdrawal = act(b, at.business, at.login, 'client.set_ai_permission', {
        clientId: at.clientId,
        enabled: false,
      });
      await waitingOn({ pid }, 'row', 'withdrawal waits on reader', 'clients');
      release.open();
      expect(await within(first, 'reader finishes')).toBe('synthetic bounded content');
      expect(codeOf(await within(withdrawal, 'withdrawal finishes'))).toBe('applied');
    } finally {
      release.open();
      await first;
    }
    expect(
      await a.withBusiness(
        at.business,
        async (tx) => await holdClientModelUse(tx, at.clientId, 'claude'),
      ),
    ).toEqual({ ok: false, code: 'CLIENT_MODEL_USE_OFF' });
  });
}

async function withdrawalBeforeReader(): Promise<void> {
  const at = await clientWithLogin();
  await assessCloudProviders();
  expect(codeOf(await choose(at, true))).toBe('applied');
  await twoConnections(async (a, b) => {
    const release = latch();
    const ready = latch();
    let pid = 0;
    const writer = a.withBusiness(at.business, async (tx) => {
      await writeClientPrivacy(tx, at.clientId, OFF);
      const [me] = await tx.query<{ pid: number }>('select pg_backend_pid() as pid');
      pid = me?.pid ?? 0;
      ready.open();
      await release.opened;
    });
    try {
      await within(ready.opened, 'withdrawal holds client');
      const reader = b.withBusiness(at.business, async (tx) => {
        const allowed = await holdClientModelUse(tx, at.clientId, 'claude');
        return allowed.ok ? 'synthetic bounded content' : allowed;
      });
      await waitingOn({ pid }, 'row', 'reader waits on withdrawal', 'for share');
      release.open();
      await within(writer, 'withdrawal commits');
      expect(await within(reader, 'reader sees withdrawal')).toEqual({
        ok: false,
        code: 'CLIENT_MODEL_USE_OFF',
      });
    } finally {
      release.open();
      await writer;
    }
  });
  expect(
    await w.db.app.withBusiness(
      w.bravo,
      async (tx) => await holdClientModelUse(tx, at.clientId, 'claude'),
    ),
  ).toEqual({ ok: false, code: 'CLIENT_MODEL_USE_OFF' });
}

async function concurrentChoices(): Promise<void> {
  const at = await clientWithLogin();
  await assessCloudProviders();
  await twoConnections(async (a, b) => {
    const results = await within(
      Promise.all(
        [a, b].map((db) =>
          act(db, at.business, at.login, 'client.set_ai_permission', {
            clientId: at.clientId,
            enabled: true,
          }),
        ),
      ),
      'two client requests complete without deadlock',
    );
    expect(results.map((result) => codeOf(result))).toEqual(['applied', 'applied']);
  });
  expect(await permission(at, at.login)).toMatchObject({
    permission: {
      modelEgress: true,
      providers: ['claude', 'chatgpt'],
      requests: [
        expect.objectContaining({ enabled: true, outcome: 'applied' }),
        expect.objectContaining({ enabled: true, outcome: 'applied' }),
      ],
    },
  });
}

describe.skipIf(noDatabase)('client content stays under the permission hold', () => {
  useClientLoginWorld();
  it(
    'two simultaneous client requests each retain their receipt without deadlocking',
    concurrentChoices,
  );
  it(
    'allows two bounded readers together, then withdrawal waits until both finish',
    readersBeforeWithdrawal,
  );
  it(
    'a reader waiting behind withdrawal sees off after the writer commits',
    withdrawalBeforeReader,
  );
});
