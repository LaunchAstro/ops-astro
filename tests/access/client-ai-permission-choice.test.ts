// SPDX-License-Identifier: AGPL-3.0-only

import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  access,
  allowReplay,
  assessCloudProviders,
  c,
  choose,
  clientWithLogin,
  codeOf,
  noDatabase,
  permission,
  useClientLoginWorld,
} from './client-ai-permission-world.ts';

describe.skipIf(noDatabase)('a client chooses whether AI may use its content', () => {
  useClientLoginWorld();

  it('withdraws allowed model use and keeps the client request beside the current setting', async () => {
    const at = await clientWithLogin();
    await allowReplay(at);
    expect(await access()).toMatchObject({
      clientPrivacy: expect.arrayContaining([
        {
          clientId: at.clientId,
          modelEgress: true,
          providers: ['replay'],
          handlesHealth: false,
          noAgentEdits: false,
        },
      ]),
    });
    expect(codeOf(await choose(at, false))).toBe('applied');
    expect(await access()).toMatchObject({
      clientPrivacy: expect.arrayContaining([
        {
          clientId: at.clientId,
          modelEgress: false,
          providers: [],
          handlesHealth: false,
          noAgentEdits: false,
        },
      ]),
    });
    const expected = {
      permission: {
        clientId: at.clientId,
        modelEgress: false,
        requests: expect.arrayContaining([
          expect.objectContaining({ enabled: true, outcome: 'applied' }),
          expect.objectContaining({ enabled: false, outcome: 'applied' }),
        ]),
      },
    };
    expect(await permission(at, at.login)).toMatchObject(expected);
    expect(await permission(at, c.admin)).toMatchObject(expected);
    expect(JSON.stringify(await permission(at, at.login))).not.toContain(at.personId);
    expect(await permission(at, c.admin)).toMatchObject({
      permission: {
        requests: expect.arrayContaining([
          expect.objectContaining({
            requestedBy: at.personId,
            enabled: false,
            outcome: 'applied',
          }),
        ]),
      },
    });
  });

  it('replays a lost response without adding another written request', async () => {
    const at = await clientWithLogin();
    const operationId = randomUUID();
    expect(codeOf(await choose(at, false, { operationId }))).toBe('applied');
    expect(codeOf(await choose(at, false, { operationId }))).toBe('applied');
    expect(await permission(at, at.login)).toMatchObject({
      permission: {
        modelEgress: false,
        requests: [expect.objectContaining({ enabled: false, outcome: 'applied' })],
      },
    });
  });

  it('retains an unassessed-provider refusal in plain words without switching model use on', async () => {
    const at = await clientWithLogin();
    const result = await choose(at, true);
    expect(codeOf(result)).toBe('PROVIDER_NOT_ASSESSED');
    expect(result).toMatchObject({
      fixes: expect.arrayContaining([expect.stringMatching(/assess/i)]),
    });
    expect(await permission(at, at.login)).toMatchObject({
      permission: {
        modelEgress: false,
        requests: [expect.objectContaining({ enabled: true, outcome: 'PROVIDER_NOT_ASSESSED' })],
      },
    });
  });

  it('turns on the named assessed cloud providers and turns them off again', async () => {
    const at = await clientWithLogin();
    await assessCloudProviders();
    expect(codeOf(await choose(at, true))).toBe('applied');
    expect(await permission(at, at.login)).toMatchObject({
      permission: {
        modelEgress: true,
        providers: ['claude', 'chatgpt'],
      },
    });
    expect(codeOf(await choose(at, false))).toBe('applied');
    expect(await permission(at, at.login)).toMatchObject({
      permission: {
        modelEgress: false,
        providers: [],
      },
    });
  });
});
