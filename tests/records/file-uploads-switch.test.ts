// SPDX-License-Identifier: AGPL-3.0-only
//
// The switch for uploads (#4004, 20261226030000): off as it is installed, on
// by the database's owner alone and only while the file scanner is proven
// working, off again whatever the scanner does.
//
// Red on main: there is no switch.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { beatScanner } from '../support/file-scans.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { openScanWorld, type ScanWorld } from './file-scan-world.ts';

const serverUrl = databaseUrlFromEnvironment();
const SET = 'select ops.set_file_uploads($1, $2, $3) as answer';

// eslint-disable-next-line max-lines-per-function -- one switch's cases, on one database
describe.skipIf(serverUrl === undefined)('the switch for uploads', () => {
  let world: ScanWorld;

  beforeAll(async () => {
    world = await openScanWorld('fsu');
  });
  beforeEach(async () => {
    if (world === undefined) return;
    await set(false);
    await beatScanner(world.db.admin);
  });
  afterAll(async () => {
    await world?.close();
  });

  const set = async (
    on: boolean | null,
    who: string | null = 'an operator',
    answer: string | null = 'the bucket is where it should be',
  ): Promise<unknown> =>
    (await world.db.admin.execute<{ answer: unknown }>(SET, [on, who, answer]))[0]?.answer;
  /** What the application reads. */
  const read = async (): Promise<Record<string, unknown> | undefined> =>
    await world.db.app.withBusiness(
      world.alpha.business,
      async (tx) => (await tx.query<Record<string, unknown>>('select * from ops.file_uploads'))[0],
    );

  it('is off as it is installed, with nobody named', async () => {
    const fresh = await openScanWorld('fsn');
    try {
      expect(await fresh.db.admin.execute('select * from ops.file_uploads')).toEqual([
        {
          singleton: true,
          uploads_on: false,
          changed_by: null,
          changed_at: null,
          bucket_answer: null,
        },
      ]);
    } finally {
      await fresh.close();
    }
  });

  it('goes on for a named person with their answer, and off again', async () => {
    expect(await set(true)).toBe(true);
    expect(await read()).toMatchObject({
      uploads_on: true,
      changed_by: 'an operator',
      changed_at: expect.any(Date),
      bucket_answer: 'the bucket is where it should be',
    });
    expect(await set(false, 'another operator')).toBe(false);
    expect(await read()).toMatchObject({
      uploads_on: false,
      changed_by: 'another operator',
      bucket_answer: null,
    });
  });

  const MISSING: Readonly<Record<string, readonly [string, string]>> = {
    'the scanner was never seen': ['seen_at = null', 'not seen in the last 10 minutes'],
    'the scanner was seen 10 minutes ago': [
      `seen_at = clock_timestamp() - interval '10 minutes'`,
      'not seen in the last 10 minutes',
    ],
    'the signatures are 48 hours old': [
      `signatures_at = clock_timestamp() - interval '48 hours'`,
      'signatures are not of the last 48 hours',
    ],
    'the signatures have no date': [
      'signatures_at = null',
      'signatures are not of the last 48 hours',
    ],
    'the signatures are of the next hour': [
      `signatures_at = clock_timestamp() + interval '1 hour'`,
      'signatures are not of the last 48 hours',
    ],
    'the last self-test failed': ['self_test_good = false', 'no good self-test'],
    'the last self-test was 2 hours ago': [
      `self_test_at = clock_timestamp() - interval '2 hours'`,
      'no good self-test',
    ],
    'no self-test was ever made': [
      'self_test_at = null, self_test_good = null',
      'no good self-test',
    ],
  };
  it.each(Object.entries(MISSING))('stays off while %s', async (_, [plant, message]) => {
    await world.db.admin.execute(`update ops.file_scanner set ${plant}`);
    await expect(set(true)).rejects.toMatchObject({
      code: '55000',
      message: expect.stringContaining(message),
    });
    expect(await read()).toMatchObject({ uploads_on: false });
    // The control: only that was missing.
    await beatScanner(world.db.admin);
    expect(await set(true)).toBe(true);
  });

  it('stays off without an answer about the bucket, and without a name', async () => {
    for (const answer of [null, '', ' '])
      // oxlint-disable-next-line no-await-in-loop -- one answer after another
      await expect(set(true, 'an operator', answer)).rejects.toMatchObject({ code: '55000' });
    expect(await set(true, null)).toBeNull();
    expect(await set(true, ' ')).toBeNull();
    expect(await set(null)).toBeNull();
    expect(await read()).toMatchObject({ uploads_on: false, changed_by: 'an operator' });
  });

  it('goes off with the scanner dead', async () => {
    await set(true);
    await world.db.admin.execute(
      `update ops.file_scanner set seen_at = null, engine = null, signatures_at = null,
         self_test_at = null, self_test_good = null`,
    );
    expect(await set(false)).toBe(false);
    expect(await read()).toMatchObject({ uploads_on: false });
  });

  it('is moved by neither the application, the mail worker nor the scanner', async () => {
    const refused = { code: '42501', message: expect.stringContaining('permission denied') };
    const parameters = [true, 'another', 'an answer'];
    const { business } = world.alpha;
    await expect(
      world.db.app.withBusiness(business, (tx) => tx.query(SET, parameters)),
    ).rejects.toMatchObject(refused);
    await expect(
      world.mail.withBusiness(business, (tx) => tx.query(SET, parameters)),
    ).rejects.toMatchObject(refused);
    await expect(world.scanner.execute(SET, parameters)).rejects.toMatchObject(refused);
    for (const text of [
      'update ops.file_uploads set uploads_on = true',
      'delete from ops.file_uploads',
      'insert into ops.file_uploads (singleton) values (true)',
      'update ops.file_scanner set seen_at = now()',
    ])
      // oxlint-disable-next-line no-await-in-loop -- one statement after another
      await expect(
        world.db.app.withBusiness(business, (tx) => tx.query(text)),
        text,
      ).rejects.toMatchObject(refused);
    expect(await read()).toMatchObject({ uploads_on: false });
  });
});
