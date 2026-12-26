// SPDX-License-Identifier: AGPL-3.0-only
//
// The scanner's settings (#4004): one owner-only file, a closed list of names,
// and no other process's login, key or secret beside it. A problem names the
// setting and never prints a value.

import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fileScannerSettings, SETTINGS_FILE } from '../../apps/file-scanner/settings.ts';
import { BUSINESS } from './file-scanner-world.ts';

const CANARY = 'made-up-canary';
const SOUND: Readonly<Record<string, string>> = {
  FILE_SCANNER: 'on',
  DATABASE_FILE_SCANNER_URL: `postgres://scan:${CANARY}@db.example.test/postgres?sslmode=require`,
  GOTRUE_URL: 'https://auth.example.test/auth/v1',
  MEDIA_GATE_SCANNER_SECRET: 's'.repeat(43),
  FILE_SCANNER_BUSINESSES: BUSINESS,
  FILE_SCANNER_HEARTBEAT_URL: 'https://watch.example.test/made-up',
};

let folder: string;
const written = (settings: Readonly<Record<string, string>>, mode = 0o600): string => {
  const file = join(folder, 'settings.env');
  writeFileSync(
    file,
    Object.entries(settings)
      .map(([name, value]) => `${name}=${value}\n`)
      .join(''),
  );
  chmodSync(file, mode);
  return file;
};
const read = (over: Readonly<Record<string, string>> = {}, env = {}, mode?: number) =>
  fileScannerSettings({ [SETTINGS_FILE]: written({ ...SOUND, ...over }, mode), ...env });

beforeAll(() => {
  folder = mkdtempSync(join(tmpdir(), 'ops-astro-scanner-settings-'));
});
afterAll(() => rmSync(folder, { recursive: true, force: true }));

// oxlint-disable-next-line max-lines-per-function -- the cases share one world
describe("the scanner's settings", () => {
  it('are taken when sound', () => {
    expect(read()).toEqual({
      database: SOUND['DATABASE_FILE_SCANNER_URL'],
      issuer: SOUND['GOTRUE_URL'],
      gateSecret: SOUND['MEDIA_GATE_SCANNER_SECRET'],
      businesses: [BUSINESS],
      heartbeat: SOUND['FILE_SCANNER_HEARTBEAT_URL'],
    });
  });

  it.each(['off', ''])('are off by "%s"', (value) => {
    expect(read({ FILE_SCANNER: value })).toBe('off');
  });

  const foreign = [
    'MEDIA_GATE_API_SECRET',
    'MEDIA_R2_KEY_ID',
    'MEDIA_R2_SECRET',
    'DATABASE_URL',
    'DATABASE_ADMIN_URL',
    'DATABASE_FORWARDER_URL',
    'SUPABASE_SERVICE_ROLE_KEY',
    'BACKUP_STORE_URL',
    'OPS_ERROR_SINK_DSN',
  ];
  it.each(foreign)('refuse %s, in the file and in the environment', (name) => {
    for (const settings of [read({ [name]: CANARY }), read({}, { [name]: CANARY })]) {
      expect(settings).toHaveProperty('problem', expect.stringContaining(name));
      expect(JSON.stringify(settings)).not.toContain(CANARY);
    }
  });

  it.each([
    ['FILE_SCANNER', CANARY],
    ['DATABASE_FILE_SCANNER_URL', CANARY],
    ['DATABASE_FILE_SCANNER_URL', `postgres://scan:${CANARY}@db.example.test/postgres`],
    ['GOTRUE_URL', ''],
    ['MEDIA_GATE_SCANNER_SECRET', CANARY],
    ['FILE_SCANNER_BUSINESSES', `${BUSINESS},${CANARY}`],
    ['FILE_SCANNER_HEARTBEAT_URL', `http://watch.example.test/${CANARY}`],
  ])('refuse a bad %s and print no value', (name, value) => {
    const settings = read({ [name]: value });
    expect(settings).toHaveProperty('problem', expect.stringContaining(name));
    expect(JSON.stringify(settings)).not.toContain(CANARY);
  });

  it.each([
    'NODE_OPTIONS',
    'NODE_V8_COVERAGE',
    'NODE_TLS_REJECT_UNAUTHORIZED',
    'NODE_EXTRA_CA_CERTS',
  ])('refuse %s in the environment', (name) => {
    expect(read({}, { [name]: CANARY })).toEqual({
      problem: `${name} may not be in the scanner's environment`,
    });
  });

  it('refuse a file others may read, and no file', () => {
    expect(read({}, {}, 0o640)).toHaveProperty('problem', expect.stringContaining('by others'));
    expect(fileScannerSettings({})).toHaveProperty('problem', expect.any(String));
  });

  it('stop the process with exit 2, no value in its words', () => {
    const run = spawnSync(process.execPath, ['scripts/ops/file-scanner.mjs', '--once'], {
      cwd: resolve(import.meta.dirname, '../..'),
      env: {
        PATH: process.env['PATH'],
        [SETTINGS_FILE]: written({ ...SOUND, GOTRUE_URL: `https://${CANARY}.example.test/` }),
      },
      encoding: 'utf8',
    });
    expect(run.status).toBe(2);
    expect(run.stderr).toContain('GOTRUE_URL');
    expect(run.stdout + run.stderr).not.toContain(CANARY);
  });
});
