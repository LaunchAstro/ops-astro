// SPDX-License-Identifier: AGPL-3.0-only
/* eslint-disable max-lines-per-function -- the suite groups independent CSV boundary cases */
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { main } from '../../apps/cli/main.ts';

const folder = mkdtempSync(join(tmpdir(), 'import-csv-file-'));
afterAll(() => rmSync(folder, { recursive: true, force: true }));
afterEach(() => vi.unstubAllGlobals());

async function run(csv: string, flags: string[] = []) {
  const path = join(folder, `${randomUUID()}.csv`);
  writeFileSync(path, csv, { mode: 0o600 });
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(
    ['client.import', '--file', path, ...flags],
    {
      OPS_ASTRO_TOKEN: 'example-private-bearer',
      OPS_ASTRO_BUSINESS: 'alpha',
      OPS_ASTRO_API_URL: 'http://127.0.0.1:8790',
    },
    {
      out: (line) => out.push(line),
      err: (line) => err.push(line),
      stdin: () => Promise.resolve(''),
    },
  );
  return { code, out: out.join('\n'), err: err.join('\n') };
}

describe('the CSV file boundary', () => {
  it.each([false, true])('a duplicate name or key names both lines (apply=%s)', async (apply) => {
    const fetch = vi.fn(() =>
      Promise.resolve(
        Response.json({
          detail: apply
            ? { status: 'created', clientId: randomUUID(), contactsCreated: 0 }
            : { status: 'create', clientId: null },
        }),
      ),
    );
    vi.stubGlobal('fetch', fetch);
    const result = await run(
      'name,external_key\nExample One,key-one\nExample Two,key-one\nExample One,key-three',
      apply ? ['--apply'] : [],
    );
    expect(result.code, result.err).toBe(1);
    expect(fetch).toHaveBeenCalledTimes(1);
    const receipt = JSON.parse(result.out) as {
      rows: { line: number; status: string; reason?: string }[];
    };
    expect(receipt.rows.slice(1)).toEqual([
      expect.objectContaining({
        line: 3,
        status: 'refused',
        reason: expect.stringContaining('line 2'),
      }),
      expect.objectContaining({
        line: 4,
        status: 'refused',
        reason: expect.stringContaining('line 2'),
      }),
    ]);
  });
  it('reads quoted commas, doubled quotes, BOM and newlines with physical line numbers and dry run by default', async () => {
    const sent: Record<string, unknown>[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((_url: string, init: RequestInit) => {
        sent.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        return Promise.resolve(
          Response.json({ detail: { status: 'create', clientId: null, contactsCreated: 0 } }),
        );
      }),
    );
    const result = await run(
      '\uFEFFname,address,main contact name\r\n"Example, One","First line\nSecond line","Example ""Person"""\r\nExample Two,,\r\n',
    );
    expect(result.code, result.err).toBe(0);
    expect(sent.map((row) => row['apply'])).toEqual([false, false]);
    expect(sent[0]?.['row']).toEqual({
      name: 'Example, One',
      address: 'First line\nSecond line',
      main_contact_name: 'Example "Person"',
    });
    const receipt = JSON.parse(result.out) as { rows: { line: number }[]; mappingFile: string };
    expect(receipt.rows.map((row) => row.line)).toEqual([2, 4]);
    expect(result.out).not.toContain('Example, One');
    expect(readFileSync(receipt.mappingFile, 'utf8')).not.toContain('Example "Person"');
  });

  it.each(['--json', '--body-file'])('refuses %s before sending a CSV', async (flag) => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const result = await run('name\nExample', [flag, '{}']);
    expect(result).toEqual({
      code: 2,
      out: '',
      err: 'cli: --file cannot be combined with --json or --body-file',
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('refuses unknown or repeated headers and an unclosed quote before any request', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    for (const csv of ['name,secret\nExample,x', 'name,name\nExample,x', 'name\n"Example']) {
      // oxlint-disable-next-line no-await-in-loop -- each malformed file must send nothing
      const result = await run(csv);
      expect(result.code).toBe(2);
      expect(result.err).not.toContain('Example');
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it('a lost answer stops further writes and keeps the operation identity without echoing file contents', async () => {
    const fetch = vi.fn(() => Promise.reject(new Error('example-private-bearer')));
    vi.stubGlobal('fetch', fetch);
    const result = await run('name\nExample One\nExample Two', ['--apply']);
    expect(result.code, result.err).toBe(3);
    expect(fetch).toHaveBeenCalledTimes(1);
    const receipt = JSON.parse(result.out) as { rows: { status: string; operationId?: string }[] };
    expect(receipt.rows[0]).toMatchObject({ status: 'unknown', operationId: expect.any(String) });
    expect(receipt.rows[1]?.status).toBe('not_attempted');
    expect(result.out).not.toContain('Example One');
    expect(result.err).not.toContain('example-private-bearer');
  });
});
