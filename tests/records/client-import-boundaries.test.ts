// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: Client import matching across people and businesses, concurrent imports, late refusal atomicity, command replay, restricted person and credential refusal, and the first-client gate over the operations client and real Postgres.
/* eslint-disable max-lines, max-lines-per-function -- each database boundary proof keeps its schedule and assertions together */
import { racingImports } from './client-import-races.ts';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createCli, type CliAnswer } from '../../apps/cli/client.ts';
import { createWorld, serverUrl, type World } from '../acceptance/world.ts';
import { grantTo, enrol, WHOLE_BUSINESS, type Member } from '../commands/fixture.ts';
import { gateRecordBody } from '../acceptance/role-case-gate-bodies.ts';
import { holdRow, waiterOf, waitPast, instantOf } from '../support/lock-wait-race.ts';
import { executeCommand } from '../../packages/core-commands/src/commands/envelope.ts';
import { connect } from '../../packages/core-records/src/index.ts';
import { GATE_ITEMS } from '../../packages/core-commands/src/index.ts';

let world: World;
const cli = (token = world.ada.token, businessKey = 'alpha', api = world.api) =>
  createCli({
    businessKey,
    credential: token,
    transport: async (path, body, credential) =>
      await api.request(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${credential}` },
        body,
      }),
  });
const detail = (answer: CliAnswer) => (answer.body as { detail: Record<string, unknown> }).detail;
describe.skipIf(serverUrl === undefined)('client import boundaries', () => {
  const send = (
    row: Record<string, unknown>,
    options: { token?: string; business?: string; operationId?: string; apply?: boolean } = {},
  ) =>
    cli(options.token, options.business).run('client.import', {
      operationId: options.operationId ?? randomUUID(),
      row,
      apply: options.apply ?? true,
    });
  const stored = async () =>
    await Promise.all(
      [
        'clients',
        'records',
        'record_links',
        'people',
        'person_identifiers',
        'record_field_changes',
        'record_types',
        'field_defs',
      ].map(
        async (table) =>
          await world.db.admin.execute(
            `select md5(coalesce(string_agg(t::text, '|' order by t::text), '')) as digest from public.${table} t`,
          ),
      ),
    );

  beforeAll(async () => {
    world = await createWorld('import_boundaries');
    await world.db.app.withBusiness(world.alpha, async (tx) => {
      await grantTo(tx, world.mia as unknown as Member, 'write', WHOLE_BUSINESS, false, 'record');
    });
    await world.db.app.withBusiness(world.bravo, async (tx) => {
      await grantTo(tx, world.bea as unknown as Member, 'write', WHOLE_BUSINESS, false, 'record');
    });
  }, 120_000);
  afterAll(async () => {
    await world?.close();
  });

  it('two people importing one external key concurrently create one client; the key is private to its business', async () => {
    const row = {
      name: 'Example concurrent client',
      external_key: 'example-shared-key',
      main_contact_name: 'Example Contact',
    };
    const both = await racingImports(world, row);
    expect(both.map((answer) => answer.status)).toEqual([200, 200]);
    expect(both.map((answer) => detail(answer)['status']).toSorted()).toEqual([
      'created',
      'exists',
    ]);
    expect(new Set(both.map((answer) => detail(answer)['clientId'])).size).toBe(1);
    const before = await stored();
    const renamed = await send({
      ...row,
      name: 'Example changed name',
      main_contact_name: 'Ignored Contact',
    });
    expect(detail(renamed)).toMatchObject({
      status: 'exists',
      clientId: detail(both[0] as CliAnswer)['clientId'],
    });
    expect(await stored()).toEqual(before);
    const elsewhere = await send(row, { token: world.bea.token, business: 'bravo' });
    expect(elsewhere.status).toBe(200);
    expect(detail(elsewhere)['status']).toBe('created');
    expect(detail(elsewhere)['clientId']).not.toBe(detail(renamed)['clientId']);
  });

  it('trimmed case-insensitive name and email match without a key; a new key never claims an existing name', async () => {
    const row = {
      name: 'Example Exact Match',
      main_contact_name: 'Example Person',
      main_contact_email: 'person@example.test',
    };
    const made = await send(row);
    expect(made.status).toBe(200);
    const before = await stored();
    const match = await send({
      ...row,
      name: '  example EXACT match  ',
      main_contact_email: ' PERSON@example.test ',
    });
    expect(detail(match)).toMatchObject({ status: 'exists', clientId: detail(made)['clientId'] });
    const wrongEmail = await send({ ...row, main_contact_email: 'different@example.test' });
    expect(wrongEmail.body).toMatchObject({ refused: true, code: 'CLIENT_NAME_TAKEN' });
    const [storedName] = await world.db.admin.execute<{ name: string }>(
      'select name from public.clients where id = $1',
      [detail(made)['clientId']],
    );
    expect(storedName?.name).toBe(row.name);
    const differentKey = await send({ ...row, external_key: 'new-source-client' });
    expect(differentKey.body).toMatchObject({ refused: true, code: 'CLIENT_NAME_TAKEN' });
    expect(await stored()).toEqual(before);
  });

  it('a late service refusal rolls back the new client, main contact, new tag and inner audit rows', async () => {
    const before = await stored();
    const [audit] = await world.db.admin.execute<{ n: number }>(
      'select count(*)::int as n from public.audit_events',
    );
    const result = await send({
      name: 'Example refused late',
      main_contact_name: 'Example Person',
      tags: 'Example new rollback tag',
      services: 'Example unknown service',
    });
    expect(result.body).toMatchObject({ refused: true, code: 'SERVICE_NOT_FOUND' });
    expect(await stored()).toEqual(before);
    const [after] = await world.db.admin.execute<{ n: number }>(
      'select count(*)::int as n from public.audit_events',
    );
    expect(after?.n).toBe((audit?.n ?? 0) + 1);
  });

  it('long operation ids work, and a replay creates no second contact or inner audit event', async () => {
    const operationId = 'x'.repeat(200);
    const row = {
      name: 'Example long operation',
      main_contact_name: 'Example Person',
      tags: 'Example replay tag',
    };
    const made = await send(row, { operationId });
    expect(made.status).toBe(200);
    const before = await stored();
    const [audit] = await world.db.admin.execute<{ n: number }>(
      "select count(*)::int as n from public.audit_events where command <> 'client.import'",
    );
    const again = await send(row, { operationId });
    expect(detail(again)).toEqual(detail(made));
    expect(await stored()).toEqual(before);
    const [after] = await world.db.admin.execute<{ n: number }>(
      "select count(*)::int as n from public.audit_events where command <> 'client.import'",
    );
    expect(after?.n).toBe(audit?.n);
  });

  it('a client-scoped person and a standing agent credential are refused before matching', async () => {
    const made = await send({
      name: 'Example private client',
      external_key: 'example-private-key',
    });
    expect(made.status).toBe(200);
    await world.db.app.withBusiness(world.alpha, async (tx) => {
      await grantTo(
        tx,
        world.noah as unknown as Member,
        'write',
        { kind: 'party', id: String(detail(made)['clientId']) },
        false,
        'record',
      );
    });
    const issued = await cli().run('credential.issue', {
      operationId: randomUUID(),
      scope: [{ collection: 'record', action: 'write' }],
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      purpose: 'Example import refusal proof',
    });
    expect(issued.status).toBe(200);
    const before = await stored();
    for (const token of [world.noah.token, String(detail(issued)['credential']), world.bea.token]) {
      // oxlint-disable-next-line no-await-in-loop -- no caller may distinguish the existing key
      const refused = await send(
        { name: 'Example private client', external_key: 'example-private-key' },
        { token },
      );
      expect(refused.status).toBeGreaterThanOrEqual(400);
      expect(JSON.stringify(refused.body)).not.toContain(String(detail(made)['clientId']));
    }
    expect(await stored()).toEqual(before);
  });

  it('a database fault in a dry run leaves no failed-attempt audit or operation row', async () => {
    await world.db.admin
      .execute(`create function public.example_import_fault() returns trigger language plpgsql as $$
      begin raise exception 'made-up storage fault'; end $$`);
    await world.db.admin
      .execute(`create trigger example_import_fault before insert on public.clients
      for each row execute function public.example_import_fault()`);
    const before = await stored();
    const [audit] = await world.db.admin.execute<{ n: number }>(
      'select count(*)::int as n from public.audit_events',
    );
    const [operations] = await world.db.admin.execute<{ n: number }>(
      'select count(*)::int as n from public.operations',
    );
    try {
      const answer = await send({ name: 'Example Storage Fault' }, { apply: false });
      expect(answer.status).toBeGreaterThanOrEqual(500);
      expect(await stored()).toEqual(before);
      const [afterAudit] = await world.db.admin.execute<{ n: number }>(
        'select count(*)::int as n from public.audit_events',
      );
      const [afterOperations] = await world.db.admin.execute<{ n: number }>(
        'select count(*)::int as n from public.operations',
      );
      expect(afterAudit?.n).toBe(audit?.n);
      expect(afterOperations?.n).toBe(operations?.n);
      const applied = await send({ name: 'Example Storage Fault' });
      expect(applied.status).toBeGreaterThanOrEqual(500);
      expect(await stored()).toEqual(before);
      const [failedApply] = await world.db.admin.execute<{ n: number }>(
        'select count(*)::int as n from public.audit_events',
      );
      expect(failedApply?.n).toBe((audit?.n ?? 0) + 1);
    } finally {
      await world.db.admin.execute('drop trigger example_import_fault on public.clients');
      await world.db.admin.execute('drop function public.example_import_fault()');
    }
  });

  it('a grant expiring after the client and contact writes rolls the whole row back', async () => {
    // The earlier replay test installed this type; holding it delays the final tag write.
    const person = await enrol(world.db.app, world.alpha, 'import-expiry');
    const grant = await world.db.app.withBusiness(
      world.alpha,
      async (tx) => await grantTo(tx, person, 'write', WHOLE_BUSINESS, false, 'record'),
    );
    const held = await holdRow(
      world.db,
      "select id from public.record_types where business_id = $1 and key = 'client_tag' for no key update",
      [world.alpha],
    );
    const pool = connect(world.db.appUrl);
    const before = await stored();
    await world.db.admin.execute(
      "update public.grants set expires_at = clock_timestamp() + interval '3 seconds' where id = $1",
      [grant],
    );
    const deadline = await instantOf(
      world.db,
      'select expires_at::text as at from public.grants where id = $1',
      [grant],
    );
    try {
      const pending = executeCommand(pool, world.alpha, person.presented, 'api', {
        command: 'client.import',
        operationId: randomUUID(),
        apply: true,
        row: {
          name: 'Example Expiring Grant',
          main_contact_name: 'Example Person',
          tags: 'Example Expiry Tag',
        },
      });
      await waiterOf(world.db, held);
      await waitPast(world.db, deadline);
      await held.letGo();
      expect(await pending).toMatchObject({ refused: true, code: 'SCOPE_NOT_GRANTED' });
      expect(await stored()).toEqual(before);
    } finally {
      await held.letGo();
      await pool.close();
    }
  });

  it('the first-client gate refuses dry run, apply and replay on a real installation with an open item', async () => {
    const operationId = randomUUID();
    const row = { name: 'Example gated import' };
    expect((await send(row, { operationId })).status).toBe(200);
    const items = GATE_ITEMS.map((item) => gateRecordBody(item));
    await world.db.admin.execute('update ops.installation set operator_business_id = $1', [
      world.alpha,
    ]);
    await world.db.admin.execute(
      `insert into ops.gate_items (item, evidence, statement)
      select * from unnest($1::text[], $2::text[], $3::text[]) on conflict (item) do nothing`,
      [
        items.map((one) => one['item']),
        items.map((one) => one['evidence']),
        items.map((one) => one['statement'] ?? null),
      ],
    );
    await world.db.admin.execute("update ops.installation set mode = 'real'");
    await world.db.admin.execute("delete from ops.gate_items where item = 'phone-alerts'");
    const before = await stored();
    for (const options of [{ apply: false }, { apply: true }, { operationId }]) {
      // oxlint-disable-next-line no-await-in-loop -- each entry to the gate is checked
      const refused = await send(row, options);
      expect(refused.body).toMatchObject({ refused: true, code: 'GATE_SHUT' });
    }
    expect(await stored()).toEqual(before);
  });
});
