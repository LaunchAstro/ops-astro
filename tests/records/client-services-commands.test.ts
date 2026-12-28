// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: A client's services over the real application: a service is a record of the service type, its name taken once per business whatever its case; adding and removing one on a client is an audited link change read back by record.get; every command repeat-safe on operationId; a service is never reached as a contact nor a contact as a service.
/* eslint-disable max-lines-per-function -- one suite on one world, its cases in order */
//
// A client's services kept over the real application (CS-7.7, R-CRM-4): a
// service is a record of the `service` type, its name once per business
// whatever its case; a teammate adds one to a client's record and removes it,
// each a link change the audit trail keeps, and `record.get` lists the
// client's services by name. Every command is safe to send twice, and a
// service is never taken for a contact or a contact for a service. Every
// name is made up.

import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import { outcome, harness, useClientsWorld } from '../authority/c32-clients-world.ts';
import { freshClient, getRecord } from './client-record-world.ts';
import {
  CONTACT,
  NOT_OF_THIS_CLIENT,
  actionsOf,
  addTo,
  send,
} from './client-contacts-commands-world.ts';
import {
  NO_SERVICE,
  SERVICE,
  linkService,
  makeService,
  serviceRecord,
  servicesOf,
  stored,
} from './client-services-world.ts';

useClientsWorld();

const OK = { status: 200, code: 'ok' };
const INVALID = { status: 422, code: 'FIELD_VALUE_INVALID' };

describe.skipIf(serverUrl === undefined)("a client's services", () => {
  it('a service is a record of the service type, its name taken once whatever its case', async () => {
    const name = `Search ads ${randomUUID().slice(0, 6)}`;
    const serviceId = await makeService(name);
    expect(await serviceRecord(serviceId)).toEqual({ type: 'service', data: { name } });
    expect(await actionsOf('record.create', serviceId)).toEqual([
      { outcome: 'applied', actor: harness.world.ada.actorId },
    ]);
    const before = await stored();
    for (const again of [name, name.toUpperCase(), `  ${name.toLowerCase()} `]) {
      // oxlint-disable-next-line no-await-in-loop -- each refusal measured alone
      expect(outcome(await send(SERVICE.make(again))), again).toEqual({
        status: 409,
        code: 'SERVICE_NAME_TAKEN',
      });
    }
    expect(await stored()).toEqual(before);
  });

  it('two makes of one service name at once leave one service; the other is refused by name', async () => {
    const name = `Websites ${randomUUID().slice(0, 6)}`;
    const both = await Promise.all([
      send(SERVICE.make(name)),
      send(SERVICE.make(name.toLowerCase())),
    ]);
    const codes = both.map((answer) => outcome(answer).code).toSorted();
    expect(codes).toEqual(['SERVICE_NAME_TAKEN', 'ok'].toSorted());
    const [row] = await harness.world.db.admin.execute<{ readonly n: number }>(
      `select count(*)::int as n from public.records r
         join public.record_types t on t.business_id = r.business_id and t.id = r.record_type_id
        where t.key = 'service' and lower(r.data->>'name') = lower($1)`,
      [name],
    );
    expect(row?.n).toBe(1);
  });

  it('a service name that is empty, too long, not text, or sent with other fields is refused by name', async () => {
    const before = await stored();
    for (const fields of [
      { name: '' },
      { name: '   ' },
      { name: 'x'.repeat(121) },
      { name: 7 },
      { name: 'A\u0000B' },
      {},
      { name: 'Websites', price: 10 },
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- each refusal measured alone
      const refused = await send(['/record/create', { type: 'service', fields }]);
      expect(outcome(refused), JSON.stringify(fields)).toEqual(INVALID);
      expect(refused.body['names'], JSON.stringify(fields)).toEqual(['fields']);
    }
    // A service is the business's, never a client's: it names no client.
    const named = await send([
      '/record/create',
      { type: 'service', clientRecordId: randomUUID(), fields: { name: 'Websites' } },
    ]);
    expect(named.status).toBeGreaterThanOrEqual(400);
    expect(named.status).toBeLessThan(500);
    expect(await stored()).toEqual(before);
  });

  it('a service added to and removed from a client is a link change the audit keeps, read back by record.get', async () => {
    const client = await freshClient('Serviced Plumbing');
    const seo = await makeService(`SEO ${randomUUID().slice(0, 6)}`);
    const ads = await makeService(`Ads ${randomUUID().slice(0, 6)}`);
    await linkService(client.id, seo);
    await linkService(client.id, ads);
    const both = await servicesOf(client.id);
    expect(both.map((row) => row.service).toSorted()).toEqual([seo, ads].toSorted());
    const read = await getRecord(client.id);
    expect(outcome(read)).toEqual(OK);
    expect(read.body['services']).toEqual(
      both.map((row) => ({ recordId: row.service, name: row.name })),
    );
    const removed = await send(SERVICE.unlink(client.id, seo));
    expect(outcome(removed)).toEqual(OK);
    expect(removed.body['detail']).toEqual({
      recordId: client.id,
      serviceRecordId: seo,
      removed: true,
    });
    expect((await servicesOf(client.id)).map((row) => row.service)).toEqual([ads]);
    // Removing a service from a client keeps the service.
    expect((await serviceRecord(seo))?.type).toBe('service');
    const ada = { outcome: 'applied', actor: harness.world.ada.actorId };
    expect(await actionsOf('record.link', client.id)).toEqual([ada, ada]);
    expect(await actionsOf('record.unlink', client.id)).toEqual([ada]);
    expect((await getRecord(client.id)).body['services']).toEqual([
      { recordId: ads, name: both.find((row) => row.service === ads)?.name },
    ]);
  });

  it('each service command is safe to send twice: a replay answers as stored, and a second add or removal changes nothing', async () => {
    const client = await freshClient('Twice Sent Cafe');
    const serviceId = await makeService(`Socials ${randomUUID().slice(0, 6)}`);
    const operationId = randomUUID();
    const first = await send(SERVICE.link(client.id, serviceId), { operationId });
    const replay = await send(SERVICE.link(client.id, serviceId), { operationId });
    expect(outcome(first)).toEqual(OK);
    expect(replay.body['detail']).toEqual(first.body['detail']);
    expect(first.body['detail']).toEqual({
      recordId: client.id,
      serviceRecordId: serviceId,
      linked: true,
    });
    const again = await send(SERVICE.link(client.id, serviceId));
    expect(outcome(again)).toEqual(OK);
    expect((again.body['detail'] as Record<string, unknown>)['linked']).toBe(false);
    expect(await servicesOf(client.id)).toHaveLength(1);
    expect(outcome(await send(SERVICE.unlink(client.id, serviceId)))).toEqual(OK);
    const twice = await send(SERVICE.unlink(client.id, serviceId));
    expect(outcome(twice)).toEqual(OK);
    expect((twice.body['detail'] as Record<string, unknown>)['removed']).toBe(false);
    expect(await servicesOf(client.id)).toEqual([]);
  });

  it('a service is never reached as a contact, nor a contact or another record as a service', async () => {
    const client = await freshClient('Kinds Apart Gym');
    const other = await freshClient('Kinds Apart Other');
    const serviceId = await makeService(`Hosting ${randomUUID().slice(0, 6)}`);
    const personId = await addTo(client.id, { name: 'Pat Person' });
    const before = await stored();
    expect(outcome(await send(CONTACT.unlink(client.id, serviceId)))).toEqual(NOT_OF_THIS_CLIENT);
    for (const notService of [personId, other.id, client.id, randomUUID()]) {
      for (const command of [
        SERVICE.link(client.id, notService),
        SERVICE.unlink(client.id, notService),
      ]) {
        // oxlint-disable-next-line no-await-in-loop -- each refusal measured alone
        expect(outcome(await send(command)), `${command[0]} ${notService}`).toEqual(NO_SERVICE);
      }
    }
    // Both a person and a service, or neither: refused by name.
    for (const body of [
      { recordId: client.id, serviceRecordId: serviceId, contactRecordId: personId },
      { recordId: client.id },
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- each refusal measured alone
      const refused = await send(['/record/link', body]);
      expect(outcome(refused), JSON.stringify(Object.keys(body))).toEqual(INVALID);
    }
    expect(await stored()).toEqual(before);
  });
});
