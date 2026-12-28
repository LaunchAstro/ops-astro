// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: Only a live client login changes and reads its own AI choice across business, client and person boundaries.

import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { enrol, grantTo } from '../commands/fixture.ts';
import { asLogin, readAs } from './c39-c-world.ts';
import {
  c,
  choose,
  clientWithLogin,
  codeOf,
  noDatabase,
  permission,
  useClientLoginWorld,
  w,
} from './client-ai-permission-world.ts';

async function sameBusinessIsolation(): Promise<void> {
  const mine = await clientWithLogin();
  const other = await clientWithLogin();
  expect(codeOf(await choose(other, false))).toBe('applied');
  expect(codeOf(await choose(mine, false, { clientId: other.clientId }))).toBe('SCOPE_NOT_GRANTED');
  expect(codeOf(await permission(other, mine.login))).toBe('NOT_FOUND');
  expect(JSON.stringify(await permission(other, mine.login))).not.toContain(other.clientId);
}

async function foreignBusinessIsolation(): Promise<void> {
  const mine = await clientWithLogin();
  const other = await clientWithLogin(w.bravo);
  expect(codeOf(await choose(mine, false, { clientId: other.clientId }))).toBe('SCOPE_NOT_GRANTED');
  expect(codeOf(await permission({ ...other, business: mine.business }, mine.login))).toBe(
    'NOT_FOUND',
  );
  const crossed = await asLogin(mine.login, other.business, 'client.set_ai_permission', {
    clientId: other.clientId,
    enabled: false,
  });
  expect(codeOf(crossed)).toBe('AUTH_NO_MEMBERSHIP');
}

async function internalReach(): Promise<void> {
  const hidden = await clientWithLogin();
  const reached = await clientWithLogin();
  const foreign = await clientWithLogin(w.bravo);
  const reader = await enrol(w.db.app, w.alpha, 'Permission Reader');
  const fabricated = { ...hidden, clientId: randomUUID() };
  const absent = await permission(fabricated, reader);
  expect(codeOf(absent)).toBe('NOT_FOUND');
  expect(await permission(hidden, reader)).toStrictEqual(absent);
  await w.db.app.withBusiness(w.alpha, async (tx) => {
    await grantTo(tx, reader, 'read', { kind: 'party', id: reached.clientId }, false, 'task');
  });
  expect(await permission(reached, reader)).toMatchObject({
    permission: { clientId: reached.clientId, canChange: false },
  });
  expect(await permission(hidden, reader)).toStrictEqual(absent);
  expect(await permission({ ...foreign, business: w.alpha }, reader)).toStrictEqual(absent);
  expect(await permission(fabricated, reader)).toStrictEqual(absent);
}

async function teammateRefusal(): Promise<void> {
  const at = await clientWithLogin();
  await w.db.app.withBusiness(w.alpha, async (tx) => {
    await grantTo(tx, c.admin, 'write', { kind: 'party', id: at.clientId }, false, 'questionnaire');
  });
  expect(codeOf(await choose({ ...at, login: c.admin }, true))).toBe('SCOPE_NOT_GRANTED');
  expect(await permission(at, at.login)).toMatchObject({
    permission: { modelEgress: false, requests: [] },
  });
}

async function revokedLogin(): Promise<void> {
  const at = await clientWithLogin();
  expect(
    codeOf(await asLogin(c.admin, at.business, 'client_login.revoke', { clientId: at.clientId })),
  ).toBe('applied');
  expect(codeOf(await choose(at, false))).toBe('AUTH_ACCESS_ENDED');
  expect(
    codeOf(await readAs(at.login, at.business, 'client.ai_permission', { clientId: at.clientId })),
  ).toBe('AUTH_ACCESS_ENDED');
}

async function providerOperand(): Promise<void> {
  const at = await clientWithLogin();
  expect(codeOf(await choose(at, true, { providers: ['replay'] }))).toBe('COMMAND_BODY_INVALID');
  expect(await permission(at, at.login)).toMatchObject({ permission: { requests: [] } });
}

describe.skipIf(noDatabase)('only the bound client login records its AI choice', () => {
  useClientLoginWorld();
  it(
    'refuses another client in the same business and exposes none of its requests',
    sameBusinessIsolation,
  );
  it(
    'refuses a foreign client and a client login entering another business',
    foreignBusinessIsolation,
  );
  it(
    'hides an unreached client like a fabricated one, with no grants or another client grant',
    internalReach,
  );
  it('refuses a teammate even with a questionnaire write grant at the client', teammateRefusal);
  it('refuses a revoked client login before recording a new request', revokedLogin);
  it(
    'refuses a provider operand instead of allowing a client to choose a test provider',
    providerOperand,
  );
});
