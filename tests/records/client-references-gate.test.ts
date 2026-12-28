// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: All reference writes are client-data and the real-data gate refuses them before storage.
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { GATE_ITEMS } from '../../packages/core-commands/src/index.ts';
import { COMMAND_EFFECTS, classOf } from '../../packages/core-wire/src/index.ts';
import { gateRecordBody } from '../acceptance/role-case-gate-bodies.ts';
import { serverUrl } from '../acceptance/world.ts';
import { MEDIA_STORE } from '../acceptance/media-envelope.ts';
import { as, harness, tiaToken, useClientsWorld } from '../authority/c32-clients-world.ts';
import { referenceClient, start, startBody } from './client-references-world.ts';
useClientsWorld();
/** Real data with every item done, then phone alerts reopened: the gate is shut. */
async function shutGateOnPhoneAlerts(): Promise<void> {
  const { admin } = harness.world.db;
  const items = GATE_ITEMS.map((item) => gateRecordBody(item));
  await admin.execute('update ops.installation set operator_business_id = $1', [
    harness.world.alpha,
  ]);
  await admin.execute(
    `insert into ops.gate_items (item, evidence, statement)
     select * from unnest($1::text[], $2::text[], $3::text[]) on conflict (item) do nothing`,
    [
      items.map((one) => one['item']),
      items.map((one) => one['evidence']),
      items.map((one) => one['statement'] ?? null),
    ],
  );
  await admin.execute("update ops.installation set mode = 'real'");
  await admin.execute("delete from ops.gate_items where item = 'phone-alerts'");
}

describe.skipIf(serverUrl === undefined)('reference writes behind the real-data gate', () => {
  it('classes all reference commands as client-data and refuses them before storage when the gate is shut', async () => {
    const clientId = await referenceClient();
    const upload = await start(clientId);
    await shutGateOnPhoneAlerts();
    const before = MEDIA_STORE.calls.length;
    for (const name of [
      'reference.upload_start',
      'reference.upload_parts',
      'reference.upload_complete',
      'reference.annotate',
    ] as const) {
      expect(classOf(COMMAND_EFFECTS[name])).toBe('client-data');
      const body =
        name === 'reference.upload_start'
          ? startBody(clientId)
          : {
              operationId: randomUUID(),
              referenceId: upload.referenceId,
              ...(name === 'reference.annotate'
                ? { field: 'likes', value: 'Do not save this' }
                : {}),
            };
      // oxlint-disable-next-line no-await-in-loop -- compare each refusal with the unchanged store before the next command
      const answer = await as('/' + name.replace('.', '/'), body, tiaToken);
      expect(answer.code).toBe('GATE_SHUT');
      expect(answer.body['names']).toEqual(['phone-alerts']);
    }
    expect(MEDIA_STORE.calls.length).toBe(before);
  });
});
