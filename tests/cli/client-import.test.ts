// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: CSV import through the shipped CLI and served API: dry-run writes nothing, twenty clients and main contacts with facts and links, repeat-safe matching, row refusals without partial clients, and agent refusal.
/* eslint-disable max-lines-per-function -- the real CLI journey keeps its steps and assertions together */
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createCli } from '../../apps/cli/client.ts';
import { createWorld, serverUrl, type World } from '../acceptance/world.ts';
import { runCli, serveApi, type ServedApi } from './cli-process-harness.ts';

describe.skipIf(serverUrl === undefined)('client CSV import through the operations CLI', () => {
  let world: World;
  let api: ServedApi;
  let folder: string;
  const env = () => ({
    OPS_ASTRO_API_URL: api.origin,
    OPS_ASTRO_BUSINESS: 'alpha',
    OPS_ASTRO_TOKEN: world.ada.token,
    OPS_ASTRO_TOKEN_FILE: join(folder, 'token'),
  });
  const cli = () =>
    createCli({
      businessKey: 'alpha',
      credential: world.ada.token,
      transport: async (path, body, token) =>
        await world.api.request(path, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
          body,
        }),
    });
  const file = (name: string, csv: string) => {
    const path = join(folder, name);
    writeFileSync(path, csv, { mode: 0o600 });
    return path;
  };
  const tables = [
    'clients',
    'records',
    'record_types',
    'field_defs',
    'record_field_changes',
    'record_links',
    'people',
    'person_identifiers',
    'operations',
    'audit_events',
  ];
  const stored = async () =>
    await Promise.all(
      tables.map(
        async (table) =>
          await world.db.admin.execute(
            `select count(*)::int as n, md5(coalesce(string_agg(t::text, '|' order by t::text), '')) as digest from public.${table} t`,
          ),
      ),
    );

  beforeAll(async () => {
    world = await createWorld('client_import');
    folder = mkdtempSync(join(tmpdir(), 'client-import-'));
    api = await serveApi(world);
    const made = await cli().run('record.create', {
      operationId: crypto.randomUUID(),
      type: 'service',
      fields: { name: 'Example service' },
    });
    expect(made.status).toBe(200);
  }, 120_000);
  afterAll(async () => {
    await api?.stop();
    await world?.close();
    if (folder !== undefined) rmSync(folder, { recursive: true, force: true });
  });

  it('twenty clients dry-run without any writes, apply with main contacts and facts, then match without changes', async () => {
    const path = file(
      'twenty.csv',
      [
        'name,lifecycle,industry,website,type,package,monthly value,services,tags,main contact name,main contact email,main contact phone,main contact role,ABN,legal name,address,source,external_key',
        ...Array.from({ length: 20 }, (_, i) =>
          [
            `Example Import ${i}`,
            i < 5 ? 'Lead' : 'Active',
            'Example industry',
            'https://example.com',
            'Example type',
            'Example package',
            '1500.50',
            'Example service',
            'Example tag;Another tag',
            `Example Person ${i}`,
            `person${i}@example.com`,
            '07 4700 0000',
            'Owner',
            '12100000691',
            `Example Legal ${i}`,
            'Example address',
            'Example source',
            `example-${i}`,
          ].join(','),
        ),
      ].join('\n'),
    );
    const before = await stored();
    const dry = await runCli(['client.import', '--file', path], env());
    expect(dry.code, dry.stderr).toBe(0);
    expect(dry.json?.['totals']).toMatchObject({
      rowsRead: 20,
      clientsCreated: 0,
      contactsCreated: 0,
      rowsMatched: 0,
      rowsRefused: 0,
    });
    expect(await stored()).toEqual(before);
    const applied = await runCli(['client.import', '--file', path, '--apply'], env());
    expect(applied.code, applied.stderr).toBe(0);
    expect(applied.json?.['totals']).toEqual({
      rowsRead: 20,
      clientsCreated: 20,
      contactsCreated: 20,
      rowsMatched: 0,
      rowsRefused: 0,
    });
    const mapping = JSON.parse(readFileSync(String(applied.json?.['mappingFile']), 'utf8')) as {
      rows: { line: number; clientId: string }[];
    };
    expect(mapping.rows).toHaveLength(20);
    expect(statSync(String(applied.json?.['mappingFile'])).mode & 0o777).toBe(0o600);
    const lifecycles: string[] = [];
    for (const row of mapping.rows) {
      // oxlint-disable-next-line no-await-in-loop -- verify each imported client's public record
      const read = await cli().run('record.get', { recordId: row.clientId });
      expect(read.status).toBe(200);
      const body = read.body as {
        record: { fields: { key: string; value: unknown }[] };
        contacts: unknown[];
        tags: unknown[];
        services: unknown[];
      };
      lifecycles.push(String(body.record.fields.find((f) => f.key === 'lifecycle')?.value));
      expect(body.record.fields.find((f) => f.key === 'monthly_value')?.value).toBe(1500.5);
      expect(body.contacts).toHaveLength(1);
      expect(body.contacts[0]).toMatchObject({ isMain: true });
      expect(body.tags).toHaveLength(2);
      expect(body.services).toHaveLength(1);
    }
    expect(lifecycles.filter((value) => value === 'Lead')).toHaveLength(5);
    expect(lifecycles.filter((value) => value === 'Active')).toHaveLength(15);
    const once = await stored();
    const again = await runCli(['client.import', '--file', path, '--apply'], env());
    expect(again.code, again.stderr).toBe(0);
    expect(again.json?.['totals']).toEqual({
      rowsRead: 20,
      clientsCreated: 0,
      contactsCreated: 0,
      rowsMatched: 20,
      rowsRefused: 0,
    });
    expect(await stored()).toEqual(once);
  }, 120_000);

  it('refuses a missing name, malformed email and unknown service by line while good rows still import', async () => {
    const path = file(
      'bad.csv',
      'name,main contact name,main contact email,services\n,Example Person,person@example.com,\nExample bad email,Example Person,not-an-email,\nExample bad service,Example Person,person@example.com,Unknown service\nExample good row,Example Person,person@example.com,Example service\n',
    );
    const result = await runCli(['client.import', '--file', path, '--apply'], env());
    expect(result.code, result.stderr).toBe(1);
    expect(result.json?.['totals']).toEqual({
      rowsRead: 4,
      clientsCreated: 1,
      contactsCreated: 1,
      rowsMatched: 0,
      rowsRefused: 3,
    });
    expect(result.json?.['rows']).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ line: 2, status: 'refused', reason: expect.any(String) }),
        expect.objectContaining({ line: 3, status: 'refused', reason: expect.any(String) }),
        expect.objectContaining({ line: 4, status: 'refused', reason: expect.any(String) }),
        expect.objectContaining({ line: 5, status: 'created' }),
      ]),
    );
    const rows = await world.db.admin.execute(
      "select name from public.clients where name like 'Example bad%'",
    );
    expect(rows).toEqual([]);
    expect(result.stdout).not.toContain('person@example.com');
  });

  it('an agent credential never imports a client', async () => {
    const path = file('agent.csv', 'name\nExample agent attempt\n');
    const before = await stored();
    const result = await runCli(['client.import', '--file', path, '--apply', '--agent'], {
      ...env(),
      OPS_ASTRO_TOKEN: world.agent.token,
    });
    expect(result.code, result.stderr).toBe(1);
    const after = await stored();
    expect(after.slice(0, -2)).toEqual(before.slice(0, -2));
  });
});
