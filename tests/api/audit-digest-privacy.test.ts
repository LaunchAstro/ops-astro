// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite conformance: Proves private audit fingerprints, replay across key rotation and legacy chain reads against the real API and database.

import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  authorised,
  BUSINESS_KEY,
  createApiFixture,
  post,
  tokenFor,
  type ApiFixture,
} from './fixture.ts';
import {
  readAuditEvents,
  verifyAuditChain,
} from '../../packages/core-commands/src/commands/audit.ts';
import { comparablePayload } from '../../packages/core-commands/src/commands/payload.ts';
import { payloadDigest } from '../../packages/core-digest/src/index.ts';
import {
  credentialKeyring,
  withCredentialKeys,
} from '../../packages/core-records/src/authority/credential-keys.ts';
import { pathOf } from '../../packages/core-wire/src/surface.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';

const ring = (id: string) => ({
  ok: true as const,
  keys: credentialKeyring(id, new Map([[id, randomBytes(32)]])),
});
const firstKey = ring('first');
const nextKey = ring('next');
// A transport starts outside the direct-call fixture's key scope.
const send = (...args: Parameters<typeof post>) =>
  withCredentialKeys({ ok: false, problem: 'transport has no keys' }, () => post(...args));

describe.skipIf(databaseUrlFromEnvironment() === undefined)(
  'private audit digests over the API',
  // oxlint-disable-next-line max-lines-per-function -- one database fixture for privacy, replay and historical chain checks
  () => {
    let fixture: ApiFixture;
    let headers: Record<string, string>;
    beforeAll(async () => {
      fixture = await createApiFixture('auditprivacy');
      headers = authorised(await tokenFor(fixture.member.presented.subject));
    }, 180_000);
    afterAll(async () => {
      await fixture?.drop();
    });

    const audit = async () => await fixture.db.app.withBusiness(fixture.business, readAuditEvents);

    it('refused invitation and read bodies cannot be confirmed by guessing their email', async () => {
      const api = fixture.compose({ delegation: firstKey });
      const operationId = randomUUID();
      const invite = {
        command: 'client_login.invite',
        operationId,
        actorId: 'ada@alpha.local',
      } as const;
      const response = await send(
        api,
        `/api/b/${BUSINESS_KEY}${pathOf('client_login.invite')}`,
        invite,
        headers,
      );
      expect(response.body['code']).toBe('FIELD_NOT_WRITABLE');
      const written = (await audit()).find((row) => row.operation_id === operationId);
      expect(written?.payload_digest).toMatch(/^[0-9a-f]{64}$/u);
      expect(written?.payload_digest).not.toBe(payloadDigest(comparablePayload(invite)));
      expect(written?.payload_digest).toBe(
        firstKey.keys.auditMac(
          fixture.business,
          fixture.member.actorId,
          invite.command,
          payloadDigest(comparablePayload(invite)),
        ),
      );
      const read = { actorId: 'ada@alpha.local' };
      const answer = await send(api, `/api/b/${BUSINESS_KEY}${pathOf('task.read')}`, read, headers);
      expect(answer.body['code']).toBe('FIELD_NOT_WRITABLE');
      const readEvent = (await audit()).at(-1);
      expect(readEvent?.command).toBe('task.read');
      expect(readEvent?.payload_digest).not.toBe(payloadDigest({ read: 'task.read', ...read }));
    });

    it('replays once across an audit key rotation and refuses a different body', async () => {
      const api = fixture.compose({ delegation: firstKey });
      const rotated = fixture.compose({ delegation: nextKey });
      const request = { operationId: randomUUID(), fields: { title: 'Made-up private title' } };
      const path = `/api/b/${BUSINESS_KEY}${pathOf('task.create')}`;
      const first = await send(api, path, request, headers);
      expect(first.status).toBe(200);
      const replay = await send(rotated, path, request, headers);
      expect(replay.status).toBe(200);
      expect(replay.body['recordId']).toBe(first.body['recordId']);
      const changed = await send(
        rotated,
        path,
        { ...request, fields: { title: 'Different made-up title' } },
        headers,
      );
      expect(changed.body['code']).toBe('OPERATION_ID_REUSED');
      const rows = (await audit()).filter((row) => row.operation_id === request.operationId);
      expect(rows.map((row) => row.outcome)).toEqual(['applied', 'replayed', 'refused']);
      const guessed = payloadDigest({ command: 'task.create', fields: request.fields });
      expect(rows.every((row) => row.payload_digest !== guessed)).toBe(true);
      expect(rows[0]?.payload_digest).not.toBe(rows[1]?.payload_digest);
    });

    it('reads and verifies legacy and keyed audit rows without holding any key', async () => {
      const legacy = payloadDigest({ old: 'made-up historical body' });
      await fixture.db.app.withBusiness(fixture.business, async (tx) => {
        await tx.query(
          `insert into audit_events
          (business_id, id, actor_id, command, outcome, payload_digest, seq, prev_hash, hash)
         values ($1, $2, $3, 'task.read', 'applied', $4, 1, null, $5)`,
          [fixture.business, randomUUID(), fixture.member.actorId, legacy, '0'.repeat(64)],
        );
      });
      await withCredentialKeys({ ok: false, problem: 'keys retired' }, async () => {
        expect((await audit()).at(-1)?.payload_digest).toBe(legacy);
        const report = await fixture.db.app.withBusiness(fixture.business, verifyAuditChain);
        expect(report.intact).toBe(true);
        expect(report.length).toBeGreaterThan(1);
      });
    });
  },
);
