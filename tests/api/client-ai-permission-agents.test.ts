// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: Real API delegated and standing credentials cannot make a client AI choice or read its history; the bound client can.

import { expect, it } from 'vitest';
import { DELEGATION_HEADER } from '../../packages/core-wire/src/index.ts';
import { clientAiCaller } from '../acceptance/client-ai-caller.ts';
import { bearer, serverUrl } from '../acceptance/world.ts';
import { credential, harness, openWorld } from './api-2-agent-credential-world.ts';
import { asCredential, issued } from './api-2-agent-credential-use-world.ts';

openWorld();

it.skipIf(serverUrl === undefined)(
  'delegated and standing agents cannot make the client choice or read its request history',
  async () => {
    const { caller, clientId } = await clientAiCaller(harness.world);
    const own = await harness.asPerson(
      'client.set_ai_permission',
      { clientId, enabled: false },
      'alpha',
      caller,
    );
    expect(own.code).toBe('ok');
    const standing = await issued();
    const identities = [
      bearer(standing.secret),
      { ...bearer(harness.world.agent.token), [DELEGATION_HEADER]: credential },
    ];
    for (const headers of identities) {
      // oxlint-disable-next-line no-await-in-loop -- separate agent identity paths
      const write = await asCredential(
        'client.set_ai_permission',
        { clientId, enabled: true },
        headers,
      );
      expect(write.code).toBe('DELEGATION_EXCLUDES_OPERATION');
      // oxlint-disable-next-line no-await-in-loop -- read after the refused write
      const read = await asCredential('client.ai_permission', { clientId }, headers);
      expect(read.code).toBe('DELEGATION_EXCLUDES_OPERATION');
      expect(read.text).not.toContain(clientId);
      expect(read.text).not.toContain(caller.personId);
    }
    const read = await harness.asPerson('client.ai_permission', { clientId }, 'alpha', caller);
    expect(read.body).toMatchObject({
      permission: {
        modelEgress: false,
        requests: [expect.objectContaining({ enabled: false })],
      },
    });
  },
);
