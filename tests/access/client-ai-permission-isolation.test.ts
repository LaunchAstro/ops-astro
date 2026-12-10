// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import { grantTo } from '../commands/fixture.ts';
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

describe.skipIf(noDatabase)('only the bound client login records its AI choice', () => {
  useClientLoginWorld();

  it('refuses another client in the same business and exposes none of its requests', async () => {
    const mine = await clientWithLogin();
    const other = await clientWithLogin();
    expect(codeOf(await choose(other, false))).toBe('applied');
    expect(codeOf(await choose(mine, false, { clientId: other.clientId }))).toBe(
      'SCOPE_NOT_GRANTED',
    );
    expect(codeOf(await permission(other, mine.login))).toBe('NOT_FOUND');
    expect(JSON.stringify(await permission(other, mine.login))).not.toContain(other.clientId);
  });

  it('refuses a foreign client and a client login entering another business', async () => {
    const mine = await clientWithLogin();
    const other = await clientWithLogin(w.bravo);
    expect(codeOf(await choose(mine, false, { clientId: other.clientId }))).toBe(
      'SCOPE_NOT_GRANTED',
    );
    expect(codeOf(await permission({ ...other, business: mine.business }, mine.login))).toBe(
      'NOT_FOUND',
    );
    const crossed = await asLogin(mine.login, other.business, 'client.set_ai_permission', {
      clientId: other.clientId,
      enabled: false,
    });
    expect(codeOf(crossed)).toBe('AUTH_NO_MEMBERSHIP');
  });

  it('refuses a teammate even with a questionnaire write grant at the client', async () => {
    const at = await clientWithLogin();
    await w.db.app.withBusiness(w.alpha, async (tx) => {
      await grantTo(
        tx,
        c.admin,
        'write',
        { kind: 'party', id: at.clientId },
        false,
        'questionnaire',
      );
    });
    expect(codeOf(await choose({ ...at, login: c.admin }, true))).toBe('SCOPE_NOT_GRANTED');
    expect(await permission(at, at.login)).toMatchObject({
      permission: { modelEgress: false, requests: [] },
    });
  });

  it('refuses a revoked client login before recording a new request', async () => {
    const at = await clientWithLogin();
    expect(
      codeOf(await asLogin(c.admin, at.business, 'client_login.revoke', { clientId: at.clientId })),
    ).toBe('applied');
    expect(codeOf(await choose(at, false))).toBe('AUTH_NO_MEMBERSHIP');
    expect(
      codeOf(
        await readAs(at.login, at.business, 'client.ai_permission', { clientId: at.clientId }),
      ),
    ).toBe('AUTH_NO_MEMBERSHIP');
  });

  it('refuses a provider operand instead of allowing a client to choose a test provider', async () => {
    const at = await clientWithLogin();
    expect(codeOf(await choose(at, true, { providers: ['replay'] }))).toBe('FIELD_VALUE_INVALID');
    expect(await permission(at, at.login)).toMatchObject({ permission: { requests: [] } });
  });
});
