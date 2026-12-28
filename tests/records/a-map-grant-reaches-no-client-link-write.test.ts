// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: Client separation through a Wayfinder map: a person, and a standing credential standing on their grants, holding record:write and task:write on one map alone are refused a client's five link writes (contact link, unlink and main contact; service link and unlink) on a client filed on that map, answered as one holding nothing, with nothing written; the map grant still edits its ticket.
/* eslint-disable max-lines-per-function -- one suite on one world, its cases in order */
//
// A grant on a Wayfinder map reaches none of a client's contact or service
// link writes (production variant: client separation). The door asks a grant
// at its own scope and, refused there, again at the covering map's record
// scope (W12, `askCovered` in `prepare.ts`). That second question is asked
// only when `coveringMap` finds a map, and `coveringMap` answers none unless
// the declaration's collection is `task`. `record.link`, `record.unlink` and
// `record.set_main_contact` are declared in `surface-records.ts` as
// `CLIENT_TARGET`: collection `record`, authorised on `target`, and
// `client-lookups.ts` asks their `record:write` at the client in `recordId`,
// party scope. So a map's grant is never asked for them, and a client's record
// is never taken for a map's ticket. An agent's covering grants are held by the
// declaration's collection too (`holdCoveringGrants`).
//
// Nothing pinned that until now. Here a person holds `record:write` and
// `task:write` on one map's record alone, the map and a ticket under it filed
// for client X; a standing credential they issued while they held those keys
// business-wide stands on the same map grants once the business grants are
// revoked. Both send the five client-link writes naming client X: a contact's
// link, unlink and main contact, a service's link and unlink. Each is answered
// exactly as a twin who holds no map grant is answered, and nothing is
// written. The controls keep it honest: the map grant still edits the ticket
// for the person and for the credential, so the grant and the credential are
// live and W12 is working; the twin is refused that edit; and the business's
// owner then sends the same five and each applies, so every write refused was
// one that would have landed. Every name is made up.

import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { tokenFor } from '../acceptance/cast.ts';
import { agentPath, bearer, call, serverUrl, type Answer } from '../acceptance/world.ts';
import {
  as,
  detailOf,
  harness,
  outcome,
  revoke,
  useClientsWorld,
} from '../authority/c32-clients-world.ts';
import { enrol, grantTo, WHOLE_BUSINESS, type Member } from '../commands/fixture.ts';
import { freshClient } from './client-record-world.ts';
import {
  CONTACT,
  addTo,
  linksOf,
  send,
  sendWithCredential,
} from './client-contacts-commands-world.ts';
import { SERVICE, linkService, makeService, servicesOf } from './client-services-world.ts';

useClientsWorld();

const OK = { status: 200, code: 'ok' };

type Body = Readonly<Record<string, unknown>>;

/** Every table a client-link write could reach, the link's own and the grants it stands on. */
const TABLES = [
  'records',
  'record_links',
  'record_types',
  'field_defs',
  'clients',
  'people',
  'person_identifiers',
  'record_field_changes',
  'memberships',
  'grants',
  'person_logins',
] as const;

/** One digest per table, every business's rows: a refusal leaves each as it was. */
const stored = async (): Promise<readonly unknown[]> =>
  await Promise.all(
    TABLES.map(
      async (table) =>
        await harness.world.db.admin.execute(
          `select md5(coalesce(string_agg(t::text, '|' order by t::text), '')) as digest
             from public.${table} t`,
        ),
    ),
  );

const unique = (name: string): string => `${name} ${randomUUID().slice(0, 6)}`;

const revisionOf = async (recordId: string): Promise<number> => {
  const [row] = await harness.world.db.admin.execute<{ readonly revision: string }>(
    'select revision::text as revision from public.records where id = $1',
    [recordId],
  );
  return Number(row?.revision);
};

/** A task made by the owner (Ada), its id. */
const created = async (body: Body): Promise<string> => {
  const made = await as('/task/create', { operationId: randomUUID(), ...body });
  expect(outcome(made), `create ${JSON.stringify(body)}`).toEqual(OK);
  return String(made.body['recordId'] ?? detailOf(made)['recordId']);
};

/** The task filed for one client, by the owner. */
const fileFor = async (taskId: string, clientId: string): Promise<void> => {
  const filed = await as('/task/set_party', {
    operationId: randomUUID(),
    recordId: taskId,
    expectedRevision: await revisionOf(taskId),
    fields: { client: clientId },
  });
  expect(outcome(filed), `file ${taskId}`).toEqual(OK);
};

/**
 * A person of the business, and a standing credential they issued holding
 * `record:write` and `task:write`, issued while they held both business-wide;
 * those two business grants are then revoked, leaving `credential:write` and
 * whatever `keep` grants them.
 */
async function narrowed(
  name: string,
  keep: (
    tx: Parameters<Parameters<typeof harness.world.db.app.withBusiness>[1]>[0],
    who: Member,
  ) => Promise<unknown>,
): Promise<{ readonly token: string; readonly secret: string }> {
  const { world } = harness;
  const who = await enrol(world.db.app, world.alpha, name);
  const wide = await world.db.app.withBusiness(world.alpha, async (tx) => {
    await grantTo(tx, who, 'write', WHOLE_BUSINESS, false, 'credential');
    await keep(tx, who);
    return [
      await grantTo(tx, who, 'write', WHOLE_BUSINESS, false, 'record'),
      await grantTo(tx, who, 'write', WHOLE_BUSINESS, false, 'task'),
    ];
  });
  const token = await tokenFor(who.presented.subject);
  const issued = await as(
    '/credential/issue',
    {
      operationId: randomUUID(),
      scope: [
        { collection: 'record', action: 'write' },
        { collection: 'task', action: 'write' },
      ],
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      purpose: unique('keeps one map current'),
    },
    token,
  );
  expect(outcome(issued), `${name} issues`).toEqual(OK);
  for (const grantId of wide) {
    // oxlint-disable-next-line no-await-in-loop -- each revocation applied alone
    expect(outcome(await revoke(grantId)), `revoke ${name}'s business grant`).toEqual(OK);
  }
  return { token, secret: String(detailOf(issued)['credential']) };
}

/** What a refusal says, with the ids every answer carries for its own request left out. */
const said = (answer: Answer): unknown => {
  const { operationId: _op, requestId: _req, auditId: _audit, ...rest } = answer.body;
  return { status: answer.status, ...rest };
};

/** The ticket edit the map grant covers (W12), on the person route or the agent route. */
const editTicket = async (
  ticket: string,
  title: string,
  via: { token?: string; secret?: string },
) => {
  const body = {
    operationId: randomUUID(),
    recordId: ticket,
    expectedRevision: await revisionOf(ticket),
    fields: { title },
  };
  return via.secret === undefined
    ? await as('/task/update', body, via.token)
    : await call(harness.world.api, agentPath('alpha', '/task/update'), body, bearer(via.secret));
};

/** One write sent by the map-only person, the twin, and each one's credential, in that order. */
async function answersTo(
  write: readonly [string, Body],
  mapped: { readonly token: string; readonly secret: string },
  twin: { readonly token: string; readonly secret: string },
): Promise<Readonly<Record<'byMap' | 'byNothing' | 'keyed' | 'keyless', Answer>>> {
  const byMap = await send(write, { token: mapped.token });
  const byNothing = await send(write, { token: twin.token });
  const keyed = await sendWithCredential(mapped.secret, write);
  const keyless = await sendWithCredential(twin.secret, write);
  return { byMap, byNothing, keyed, keyless };
}

describe.skipIf(serverUrl === undefined)("a map's grant and a client's links", () => {
  it("a map-scoped grant, by person or standing credential, reaches none of a client's five link writes and writes nothing", async () => {
    const client = await freshClient('Mapped Client');
    const main = await addTo(client.id, { name: 'Mara Main' }, true);
    const leaving = await addTo(client.id, { name: 'Lee Leaving' });
    const rising = await addTo(client.id, { name: 'Remy Rising' });
    const former = await addTo(client.id, { name: 'Fay Former' });
    expect(outcome(await send(CONTACT.unlink(client.id, former))), 'Fay leaves').toEqual(OK);
    const kept = await makeService(unique('Mapped SEO'));
    const offered = await makeService(unique('Mapped Ads'));
    await linkService(client.id, kept);

    const map = await created({ fields: { title: unique('Client map') }, taskType: 'map' });
    // A map's client is locked once it has content, so it is filed first.
    await fileFor(map, client.id);
    const ticket = await created({ fields: { title: unique('Client ticket') }, parentId: map });
    await fileFor(ticket, client.id);

    const mapped = await narrowed('mo-map-only', async (tx, who) => {
      await grantTo(tx, who, 'write', { kind: 'record', id: map }, false, 'record');
      await grantTo(tx, who, 'write', { kind: 'record', id: map }, false, 'task');
    });
    const twin = await narrowed('nil-no-map', () => Promise.resolve());

    const writes: readonly (readonly [string, readonly [string, Body]])[] = [
      ['contact link', CONTACT.link(client.id, former)],
      ['contact unlink', CONTACT.unlink(client.id, leaving)],
      ['main contact', CONTACT.main(client.id, rising)],
      ['service link', SERVICE.link(client.id, offered)],
      ['service unlink', SERVICE.unlink(client.id, kept)],
    ];
    const links = await linksOf(client.id);
    const services = await servicesOf(client.id);
    const before = await stored();
    for (const [name, write] of writes) {
      // oxlint-disable-next-line no-await-in-loop -- each refusal measured alone
      const answers = await answersTo(write, mapped, twin);
      expect(answers.byMap.status, `${name}: the person is refused`).toBeGreaterThanOrEqual(400);
      expect(said(answers.byMap), `${name}: the person is answered as one holding nothing`).toEqual(
        said(answers.byNothing),
      );
      expect(answers.keyed.status, `${name}: the credential is refused`).toBeGreaterThanOrEqual(
        400,
      );
      expect(
        said(answers.keyed),
        `${name}: the credential is answered as one holding nothing`,
      ).toEqual(said(answers.keyless));
    }
    expect(await stored(), 'nothing written').toEqual(before);
    expect(await linksOf(client.id)).toEqual(links);
    expect(await servicesOf(client.id)).toEqual(services);

    // The map grant is live and covers its ticket (W12), for the person and the credential.
    expect(outcome(await editTicket(ticket, 'Edited on the map', { token: mapped.token }))).toEqual(
      OK,
    );
    expect(outcome(await editTicket(ticket, 'Edited by key', { secret: mapped.secret }))).toEqual(
      OK,
    );
    expect(
      (await editTicket(ticket, 'Never', { token: twin.token })).status,
    ).toBeGreaterThanOrEqual(400);
    expect(
      (await editTicket(ticket, 'Never', { secret: twin.secret })).status,
    ).toBeGreaterThanOrEqual(400);

    // Each write refused was one that lands for a caller holding the client.
    for (const [name, write] of writes) {
      // oxlint-disable-next-line no-await-in-loop -- in order, as one teammate would
      expect(outcome(await send(write)), `${name} by the owner`).toEqual(OK);
    }
    const after = await linksOf(client.id);
    expect(after.find((row) => row.person === main)?.main).toBe(false);
    expect(after.find((row) => row.person === rising)?.main).toBe(true);
    expect((await servicesOf(client.id)).map((row) => row.service)).toEqual([offered]);
  });
});
