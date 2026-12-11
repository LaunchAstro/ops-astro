// SPDX-License-Identifier: AGPL-3.0-only

import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import type { CommandResult } from '../../packages/core-commands/src/commands/register-store.ts';
import type { Member } from '../commands/fixture.ts';
import { grantTo } from '../commands/fixture.ts';
import { acceptedAt } from './c39-c-reinvite-world.ts';
import { asLogin, c, codeOf, placed, readAs, w, type Placed } from './c39-c-world.ts';

export { c, codeOf, noDatabase, useClientLoginWorld, w } from './c39-c-world.ts';

export async function clientWithLogin(
  business: string = w.alpha,
): Promise<Placed & { readonly login: Member; readonly invitationId: string }> {
  const at = await placed(business);
  return { ...at, ...(await acceptedAt(at)) };
}

export async function privacyManager(): Promise<void> {
  await w.db.app.withBusiness(w.alpha, async (tx) => {
    await grantTo(tx, c.admin, 'manage', undefined, false, 'privacy');
  });
}

export async function assessProvider(service: string): Promise<void> {
  await privacyManager();
  const result = await asLogin(c.admin, w.alpha, 'privacy.set_overseas_service', {
    service,
    receives: 'Synthetic answers',
    where: 'This test installation',
    trainsOnIt: 'no',
    contract: 'Synthetic assessment',
    toConfirm: false,
    inUse: true,
  });
  expect(codeOf(result)).toBe('applied');
}

export const choose = (
  at: Placed & { readonly login: Member },
  enabled: boolean,
  extra: Readonly<Record<string, unknown>> = {},
): Promise<CommandResult> =>
  asLogin(at.login, at.business, 'client.set_ai_permission', {
    operationId: randomUUID(),
    clientId: at.clientId,
    enabled,
    ...extra,
  });

export const permission = (at: Placed, who: Member): Promise<CommandResult> =>
  readAs(who, at.business, 'client.ai_permission', { clientId: at.clientId });

export const access = (): Promise<CommandResult> => readAs(c.admin, w.alpha, 'access.read');

export async function allowReplay(at: Placed): Promise<void> {
  await assessProvider('replay');
  const result = await asLogin(c.admin, at.business, 'client.set_privacy', {
    clientId: at.clientId,
    modelEgress: true,
    providers: ['replay'],
    handlesHealth: false,
    noAgentEdits: false,
    requestedBy: 'Casey Example',
    requestedOn: '2026-12-10',
    requestLink: 'https://example.test/client-request',
  });
  expect(codeOf(result)).toBe('applied');
}

export async function assessCloudProviders(): Promise<void> {
  await assessProvider('claude');
  await assessProvider('chatgpt');
}
