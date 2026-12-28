// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: A real history read holds admission while login revocation waits; subsequent reads refuse the ended login.

import { expect, it } from 'vitest';
import { withSession, type TenantQuery } from '../../packages/core-records/src/index.ts';
import { runRead } from '../../packages/core-commands/src/reads/dispatch.ts';
import { latch } from './enrolment-accept-world.ts';
import { act, twoConnections, within } from './c39-c-race-world.ts';
import { waitingOn } from './c39-c-pause-world.ts';
import {
  c,
  choose,
  clientWithLogin,
  codeOf,
  noDatabase,
  permission,
  useClientLoginWorld,
} from './client-ai-permission-world.ts';

useClientLoginWorld();

it.skipIf(noDatabase)(
  'login revocation waits for admitted permission history, then the next read refuses',
  async () => {
    const at = await clientWithLogin();
    expect(codeOf(await choose(at, false))).toBe('applied');
    await twoConnections(async (a, b) => {
      const ready = latch();
      const release = latch();
      let pid = 0;
      const reading = withSession(a, at.business, at.login.presented, async (tx, session) => {
        const paused: TenantQuery = {
          businessId: tx.businessId,
          query: async <Row>(text: string, parameters?: readonly unknown[]) => {
            if (text.includes('jsonb_agg(to_jsonb(r)')) {
              const [me] = await tx.query<{ pid: number }>('select pg_backend_pid() as pid');
              pid = me?.pid ?? 0;
              ready.open();
              await release.opened;
            }
            return await tx.query<Row>(text, parameters);
          },
        };
        return await runRead(paused, session, {
          read: 'client.ai_permission',
          clientId: at.clientId,
        });
      });
      await within(ready.opened, 'history admission');
      const revoking = act(b, at.business, c.admin, 'client_login.revoke', {
        clientId: at.clientId,
      });
      try {
        await waitingOn({ pid }, 'advisory', 'revocation waits for admitted history');
      } finally {
        release.open();
        expect(await within(reading, 'admitted history finishes')).toMatchObject({
          permission: {
            clientId: at.clientId,
            requests: [expect.objectContaining({ enabled: false })],
          },
        });
        expect(codeOf(await within(revoking, 'revocation finishes'))).toBe('applied');
      }
    });
    expect(codeOf(await permission(at, at.login))).toBe('AUTH_ACCESS_ENDED');
  },
);
