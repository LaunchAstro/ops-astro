// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: The client board read serves people, refuses agent credentials, respects business and client grants, and counts only readable open tasks.
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { agentPath, bearer, call, serverUrl } from '../acceptance/world.ts';
import {
  as,
  createClient,
  harness,
  outcome,
  tia,
  tiaToken,
  useClientsWorld,
} from '../authority/c32-clients-world.ts';
import { grantTo } from '../commands/fixture.ts';
import { freshClient, update } from './client-record-world.ts';
import { CONTACT, send } from './client-contacts-commands-world.ts';
import { linkService, makeService } from './client-services-world.ts';

useClientsWorld();

describe.skipIf(serverUrl === undefined)('the Clients board read', () => {
  case1();
  case2();
  case3();
  case4();
  case5();
});

function case1(): void {
  it('returns live clients, their facts and service names in one answer, including leads for the Leads tab', async () => {
    const client = await freshClient('Board Dental');
    expect(
      outcome(
        await update(client.id, client.revision, {
          industry: 'Dental',
          lifecycle: 'Active',
          client_type: 'Business',
          monthly_value: 2700.5,
        }),
      ),
    ).toEqual({ status: 200, code: 'ok' });
    const service = await makeService(`Board SEO ${randomUUID().slice(0, 6)}`);
    await linkService(client.id, service);
    const contact = await send(CONTACT.add(client.id, { name: 'Board main contact' }, true));
    expect(outcome(contact)).toEqual({ status: 200, code: 'ok' });
    const lead = await freshClient('Board Lead');
    await update(lead.id, lead.revision, { lifecycle: ' Lead ' });
    const answer = await as('/client/board', {});
    expect(outcome(answer)).toEqual({ status: 200, code: 'ok' });
    const rows = answer.body['clients'] as readonly Record<string, unknown>[];
    expect(rows.find((row) => row['clientId'] === client.id)).toMatchObject({
      industry: 'Dental',
      lifecycle: 'Active',
      type: 'Business',
      monthlyValue: 2700.5,
      tags: [],
      mainContact: 'Board main contact',
      open: 0,
    });
    expect(rows.find((row) => row['clientId'] === client.id)?.['services']).toHaveLength(1);
    expect(rows.find((row) => row['clientId'] === lead.id)?.['lifecycle']).toBe('Lead');
  });
}

function case2(): void {
  it('withholds foreign businesses and other clients from a person granted one client', async () => {
    const mine = await createClient(`Board scoped ${randomUUID()}`);
    const sibling = await createClient(`Board sibling ${randomUUID()}`);
    const foreign = await createClient(
      `Board foreign ${randomUUID()}`,
      harness.world.bea.token,
      'bravo',
    );
    await harness.world.db.app.withBusiness(harness.world.alpha, async (tx) => {
      await grantTo(tx, tia, 'read', { kind: 'party', id: mine }, false, 'record');
    });
    const answer = await as('/client/board', {}, tiaToken);
    expect(outcome(answer)).toEqual({ status: 200, code: 'ok' });
    expect(answer.body['clients']).toEqual([expect.objectContaining({ clientId: mine })]);
    expect(answer.text).not.toContain(sibling);
    expect(answer.text).not.toContain(foreign);
    expect(outcome(await as('/client/board', {}, harness.world.noah.token))).toEqual({
      status: 403,
      code: 'SCOPE_NOT_GRANTED',
    });
  });
}

function case3(): void {
  it('counts open tasks only when the caller may read those tasks', async () => {
    const client = await createClient(`Board hidden work ${randomUUID()}`);
    await harness.world.db.app.withBusiness(harness.world.alpha, async (tx) => {
      await grantTo(tx, tia, 'read', { kind: 'party', id: client }, false, 'record');
    });
    const task = await harness.freshTask('Board open work hidden from Tia');
    expect(
      outcome(
        await harness.asPerson('task.set_party', {
          recordId: task.id,
          expectedRevision: task.revision,
          fields: { client },
        }),
      ),
    ).toEqual({ status: 200, code: 'ok' });
    const owner = await as('/client/board', {});
    expect(outcome(owner)).toEqual({ status: 200, code: 'ok' });
    expect(owner.body['clients']).toContainEqual(
      expect.objectContaining({ clientId: client, open: 1 }),
    );
    const scoped = await as('/client/board', {}, tiaToken);
    expect(outcome(scoped)).toEqual({ status: 200, code: 'ok' });
    expect(scoped.body['clients']).toContainEqual(
      expect.objectContaining({ clientId: client, open: 0 }),
    );
  });
}

// Uses public tag commands, so the board cannot pass on an empty projection.
function case4(): void {
  it('projects a real client tag by name and drops it after unlinking', async () => {
    const client = await freshClient('Board tagged client');
    const name = `Board priority ${randomUUID().slice(0, 6)}`;
    const created = await send([
      '/record/create',
      { type: 'client_tag', clientRecordId: client.id, fields: { name } },
    ]);
    expect(outcome(created)).toEqual({ status: 200, code: 'ok' });
    const tagRecordId = (created.body['detail'] as Record<string, unknown>)['recordId'];
    const answer = await as('/client/board', {});
    expect(outcome(answer)).toEqual({ status: 200, code: 'ok' });
    expect(answer.body['clients']).toContainEqual(
      expect.objectContaining({ clientId: client.id, tags: [name] }),
    );
    expect(outcome(await send(['/record/unlink', { recordId: client.id, tagRecordId }]))).toEqual({
      status: 200,
      code: 'ok',
    });
    const unlinked = await as('/client/board', {});
    expect(unlinked.body['clients']).toContainEqual(
      expect.objectContaining({ clientId: client.id, tags: [] }),
    );
  });
}

function case5(): void {
  it.each(['record', 'task'])(
    'refuses a %s-read credential even when its issuer can read the client board',
    async (collection) => {
      const client = await freshClient(`Board withheld ${randomUUID()}`);
      await update(client.id, client.revision, { monthly_value: 7500 });
      const human = await as('/client/board', {});
      expect(human.body['clients']).toContainEqual(
        expect.objectContaining({ clientId: client.id, monthlyValue: 7500 }),
      );
      const issued = await as('/credential/issue', {
        operationId: randomUUID(),
        scope: [{ collection, action: 'read' }],
        expiresAt: new Date(Date.now() + 3600000).toISOString(),
        purpose: 'Read records or tasks without client board access',
      });
      expect(outcome(issued)).toEqual({ status: 200, code: 'ok' });
      const secret = String((issued.body['detail'] as Record<string, unknown>)['credential']);
      const answer = await call(
        harness.world.api,
        agentPath('alpha', '/client/board'),
        {},
        bearer(secret),
      );
      expect(outcome(answer)).toEqual({ status: 403, code: 'DELEGATION_EXCLUDES_OPERATION' });
      expect(answer.body).not.toHaveProperty('clients');
      expect(answer.text).not.toContain(client.id);
    },
  );
}
