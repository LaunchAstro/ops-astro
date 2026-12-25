// SPDX-License-Identifier: AGPL-3.0-only
//
// The release command's own judgements (#3890), over stand-ins: the one class it takes, its
// settings, who and the words it asks for, that nothing is written before them, and what it says
// once the switch is read back. What the statements do to real rows is proven in
// tests/access/cloud-mail-release*.test.ts.

import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { NOTHING_SENT } from '../../packages/core-custody/src/email-class.ts';
import { UNSENT } from '../../packages/core-custody/src/password-link-rows.ts';
import { releaseCommand, releaseSettings } from '../../scripts/ops/cloud-mail.ts';
import { phraseFor, releaseOrder } from '../../scripts/ops/cloud-mail-release.ts';
import { WITHHELD } from '../../scripts/ops/cloud-mail-waiting.ts';
import type { Gate } from '../../scripts/ops/operator.ts';
import { ADMITTED, NOTICES, run } from './cloud-mail-release.fixture.ts';

const REF = 'abcdefghijklmnopqrst';
const OTHER = 'tsrqponmlkjihgfedcba';
const address = (ref: string, search = '?sslmode=require'): string =>
  Object.assign(new URL('postgresql://aws-0-ap-southeast-2.pooler.supabase.com:5432/postgres'), {
    username: `postgres.${ref}`,
    password: 'made-up',
    search,
  }).toString();
const ENV = {
  PRODUCTION_PROJECT_REF: REF,
  STAGING_PROJECT_REF: OTHER,
  DATABASE_ADMIN_URL: address(REF),
  DATABASE_URL: address(REF),
  GOTRUE_URL: `https://${REF}.supabase.co/auth/v1`,
  OPS_ASTRO_TOKEN: 'made-up',
  OPS_ASTRO_BUSINESS: 'alpha',
  OPS_ASTRO_DEPLOYMENTS: '/made-up',
  DELEGATION_CREDENTIAL_KEY_ID: 'made-up',
  DELEGATION_CREDENTIAL_KEYS: `made-up:${Buffer.alloc(32, 7).toString('base64url')}`,
};
const records = mkdtempSync(join(tmpdir(), 'mail-release-'));
afterAll(() => rmSync(records, { recursive: true, force: true }));
const gate: Gate = { ...ADMITTED, records };
const typed = 'release staff';
const lostWith = (message: string) => async (): Promise<void> =>
  await Promise.reject(new Error(message));

describe('which class', () => {
  it.each([
    [],
    ['all'],
    ['staff', 'client'],
    ['staff', 'staff'],
    ['staff,client'],
    ['Staff'],
    [''],
  ])('refuses %j', (...named) => {
    expect(() => releaseOrder(named)).toThrow('name one class');
  });

  it('takes one class, looks unless told to apply, and holds back what waited unless told', () => {
    expect(releaseOrder(['client'])).toEqual({ only: 'client', sendWaiting: false, apply: false });
    expect(releaseOrder(['staff', '--send-waiting', '--apply'])).toEqual({
      only: 'staff',
      sendWaiting: true,
      apply: true,
    });
    expect(() => releaseOrder(['staff', '--yes'])).toThrow('name one class');
  });
});

describe('the settings', () => {
  it('takes production, and asks a look for its database address alone', () => {
    expect(releaseSettings(ENV, true)).toEqual([]);
    expect(releaseSettings({ ...ENV, DATABASE_URL: '', OPS_ASTRO_TOKEN: '' }, false)).toEqual([]);
  });

  it('names every missing setting in one answer, before anything connects', async () => {
    const lines: string[] = [];
    const status = await releaseCommand({}, ['staff', '--apply'], (line) => lines.push(line));
    const printed = lines.join('\n');
    expect(status).toBe(1);
    for (const name of Object.keys(ENV).filter((one) => !one.startsWith('DELEGATION')))
      expect(printed).toContain(name);
    expect(printed).toContain('DELEGATION_CREDENTIAL_');
    expect(printed).toContain('nothing was changed');
  });

  it("refuses another installation's address and one without TLS, by name and never by value", () => {
    const found = releaseSettings(
      { ...ENV, DATABASE_ADMIN_URL: address(OTHER), DATABASE_URL: address(REF, '') },
      true,
    ).join('\n');
    expect(found).toContain("DATABASE_ADMIN_URL reaches staging's project");
    expect(found).toContain('DATABASE_URL does not require TLS');
    for (const value of [REF, OTHER, 'made-up', 'pooler']) expect(found).not.toContain(value);
    expect(
      releaseSettings({ ...ENV, GOTRUE_URL: `https://${OTHER}.supabase.co/auth/v1` }, true),
    ).toEqual(["GOTRUE_URL is not production's sign-in address"]);
  });
});

describe('who and the words', () => {
  it('asks who first, and a refused operator sees no counts', async () => {
    const done = await run(
      { apply: true },
      { gate: { ok: false, reason: 'not a person' }, waiting: [[NOTICES]] },
    );
    expect(done.status).toBe(1);
    expect(done.printed).toContain('not a person');
    expect(done.printed).not.toContain('notice_at_once');
    expect(done.wrote).toEqual([]);
  });

  it.each([undefined, '', 'yes', 'release client', 'release Staff', 'release staff '])(
    'changes nothing when %j is typed',
    async (words) => {
      const done = await run({ apply: true }, { typed: words });
      expect(done.asked).toEqual(['Type "release staff" to go on: ']);
      expect(done.status).toBe(1);
      expect(done.wrote).toEqual([]);
    },
  );

  it('asks for other words when what waited is to be sent, and the plain ones do not do', async () => {
    const order = { only: 'staff', sendWaiting: true, apply: true } as const;
    expect(phraseFor(order)).toBe('release staff and send what waited');
    const done = await run(order, { typed, waiting: [[NOTICES]] });
    expect(done.status).toBe(1);
    expect(done.wrote).toEqual([]);
  });

  it.each([
    [
      'no longer the operator',
      'the operator no longer holds the key',
      'the operator no longer holds the key',
    ],
    ['a fault', 'connect 203.0.113.9', 'could not be asked again'],
  ])('refuses %s after the words, with no fault text', async (_name, message, said) => {
    const done = await run(
      { apply: true },
      { typed, gate: { ...ADMITTED, records, stillOperator: lostWith(message) } },
    );
    expect(done.status).toBe(1);
    expect(done.printed).toContain(said);
    expect(done.printed).not.toContain('203.0.113.9');
    expect(done.wrote).toEqual([]);
  });
});

describe('between the look and the words', () => {
  it.each([
    ['the switch', { mode: 'live', classes: ['client'] }],
    ['the evidence', { evidence: 'another release' }],
    ['the test', { test: 'bounced' }],
    ['the worker', { worker: false }],
  ])('refuses when %s changed', async (_name, changed) => {
    const done = await run({ apply: true }, { typed, gate, looks: [{}, changed] });
    expect(done.status).toBe(1);
    expect(done.printed).toContain('something changed since the look');
    expect(done.wrote).toEqual([]);
  });

  it('refuses when more waits than was shown', async () => {
    const more = { ...NOTICES, waiting: 4, mails: 4 };
    const done = await run({ apply: true }, { typed, gate, waiting: [[NOTICES], [more]] });
    expect(done.status).toBe(1);
    expect(done.printed).toContain('something changed since the look');
    expect(done.wrote).toEqual([]);
  });

  it('refuses while a sending pass runs', async () => {
    const done = await run({ apply: true }, { typed, gate, looks: [{}, { passRunning: true }] });
    expect(done.status).toBe(1);
    expect(done.printed).toContain('a sending pass is running');
    expect(done.wrote).toEqual([]);
  });

  it('opens no switch when anything still waits after the holding back', async () => {
    const done = await run({ apply: true }, { typed, gate, waiting: [[NOTICES]] });
    expect(done.status).toBe(1);
    expect(done.printed).toContain('new mail arrived during the release');
    expect(done.wrote.join('\n')).not.toContain("set mode = 'live'");
  });
});

describe('the act', () => {
  const waiting = [[NOTICES], [NOTICES], []];

  it('leaves evidence no worker reads as proof that nothing went, which would send it again', () => {
    expect([...NOTHING_SENT, ...UNSENT]).not.toContain(WITHHELD);
  });

  it('holds back, audits, then opens the switch, reads it back and leaves its record', async () => {
    const done = await run({ apply: true }, { typed, gate, waiting });
    expect(done.status, done.printed).toBe(0);
    expect(done.printed).toContain('released staff. The switch now reads: live for staff.');
    const at = (text: string): number => done.wrote.findIndex((one) => one.includes(text));
    expect(at('inbox_delivery_attempts')).toBeGreaterThan(-1);
    expect(at('into audit_events')).toBeGreaterThan(at('inbox_delivery_attempts'));
    expect(at("set mode = 'live'")).toBe(done.wrote.length - 1);
    // The owner's one test is read and never written.
    expect(done.wrote.join('\n')).not.toMatch(/owner_test/u);
    expect(existsSync(join(records, 'deployments.jsonl'))).toBe(true);
  });

  it('ends red when the switch reads other than it was left', async () => {
    const done = await run(
      { apply: true },
      { typed, gate, waiting, after: { mode: 'off', classes: [] } },
    );
    expect(done.status).toBe(1);
    expect(done.printed).toContain('The switch now reads: off.');
    expect(done.printed).toContain('NOT AS RELEASED');
  });

  it('says the release stands when only its deployment record failed', async () => {
    const done = await run(
      { apply: true },
      { typed, waiting, gate: { ...ADMITTED, records, recordSignIn: lostWith('made up') } },
    );
    expect(done.status).toBe(1);
    expect(done.printed).toContain('the release stands and is audited');
  });
});
