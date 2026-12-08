// SPDX-License-Identifier: AGPL-3.0-only
//
// A link command names one thing to link: `record.link` and `record.unlink`
// take a person as `contactRecordId` or a service as `serviceRecordId`, one of
// the two. A body naming neither, or both, is refused by the operand check
// (`FIELD_VALUE_INVALID`, both fields named), as `record.set_main_contact`
// refuses a body with no person: before the client is looked up, so a body
// that names no client is told what is missing, not NOT_FOUND. The surface
// inventory reads a 404 to such a body as "no route". Nothing is written.
// Every name is made up.

import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import { as, harness, outcome, useClientsWorld } from '../authority/c32-clients-world.ts';
import { freshClient } from './client-record-world.ts';
import { addTo } from './client-contacts-commands-world.ts';
import { makeService, stored } from './client-services-world.ts';

useClientsWorld();

const ONE_OF_THEM = {
  status: 422,
  code: 'FIELD_VALUE_INVALID',
  names: ['contactRecordId', 'serviceRecordId'],
};

const refusalOf = async (path: string, body: Readonly<Record<string, unknown>>) => {
  const answer = await as(
    path,
    { operationId: randomUUID(), ...body },
    harness.world.ada.token,
    'alpha',
  );
  return { ...outcome(answer), names: answer.body['names'] };
};

describe.skipIf(serverUrl === undefined)('a link command names one thing to link', () => {
  it('a body naming neither a person nor a service, or both, is refused by name, with or without a client', async () => {
    const client = await freshClient('One Of Them Client');
    const personId = await addTo(client.id, { name: 'Oona Person' });
    const serviceId = await makeService(`One Of Them Ads ${randomUUID().slice(0, 6)}`);
    const before = await stored();
    for (const path of ['/record/link', '/record/unlink']) {
      for (const body of [
        {},
        { recordId: client.id },
        { contactRecordId: personId, serviceRecordId: serviceId },
        { recordId: client.id, contactRecordId: personId, serviceRecordId: serviceId },
      ]) {
        // oxlint-disable-next-line no-await-in-loop -- each refusal measured alone
        const refused = await refusalOf(path, body);
        expect(refused, `${path} ${Object.keys(body).join(',')}`).toEqual(ONE_OF_THEM);
      }
    }
    expect(await stored()).toEqual(before);
  });
});
