// SPDX-License-Identifier: AGPL-3.0-only
//
// The look a release starts with (#3890), over stand-ins: what it shows, that it writes nothing,
// and every part it refuses to release without, all in one answer and before anything is asked.

import { describe, expect, it } from 'vitest';
import { NOTICES, READY, run, type World } from './cloud-mail-release.fixture.ts';

const refusals: readonly (readonly [string, World, string])[] = [
  ['the worker', { looks: [{ worker: false }] }, 'no active mail worker'],
  ['the schedule', { jobs: [] }, 'schedule is not installed'],
  ['a running schedule', { jobs: [{ active: false, ours: true }] }, 'switched off'],
  ['our schedule', { jobs: [{ active: true, ours: false }] }, 'calls another address'],
  ['a sent test', { looks: [{ test: null }] }, 'has not been sent'],
  ['a delivered test', { looks: [{ test: 'accepted' }] }, 'is accepted, not delivered'],
  ['a finished test', { looks: [{ mode: 'owner_test' }] }, 'still on its way'],
  ['the function', { answer: () => new Response(null, { status: 404 }) }, 'is not deployed'],
  [
    "the function's settings",
    { answer: () => new Response('boot', { status: 503 }) },
    'one of its settings may be missing',
  ],
  [
    'our own answer',
    { answer: () => new Response('{"message":"no authorization"}', { status: 401 }) },
    'does not answer as ours',
  ],
  ['a login that reads all', { looks: [{ reads: false }] }, 'cannot read every business'],
  ['a class still off', { looks: [{ mode: 'live', classes: ['staff'] }] }, 'released already'],
];

describe('the look', () => {
  it('shows counts, the switch now and after and what is left today, and writes nothing', async () => {
    const look = await run({}, { waiting: [[NOTICES]] });
    expect(look.status, look.printed).toBe(0);
    for (const line of [
      'now: off. After: live for staff.',
      'notice_at_once: 3 waiting (3 mails, oldest 10 days), 0 run out or stopped',
      '17 of 20 mails left',
      'HELD BACK for good',
      'Nothing was changed. Add --apply',
    ])
      expect(look.printed).toContain(line);
    expect(look.printed).not.toContain(READY.evidence);
    expect(look.asked).toEqual([]);
    expect(look.wrote).toEqual([]);
  });

  it('keeps the class already released in what comes after', async () => {
    const look = await run({ only: 'client' }, { looks: [{ mode: 'live', classes: ['staff'] }] });
    expect(look.printed).toContain('now: live for staff. After: live for staff and client.');
    // An earlier pause may have left classes beside a closed switch: those are not carried on.
    const off = await run({ only: 'client' }, { looks: [{ mode: 'off', classes: ['staff'] }] });
    expect(off.printed).toContain('now: off. After: live for client.');
  });

  it('names every missing part in one answer on an installation where nothing is set up', async () => {
    const look = await run(
      { apply: true },
      {
        looks: [{ test: null, worker: false, login: false, cron: false, net: false }],
        answer: () => new Response('{"code":"NOT_FOUND"}', { status: 404 }),
      },
    );
    expect(look.status).toBe(1);
    for (const part of [
      'ops-mail is not deployed',
      "mail's own database login is not there: run provision",
      'no active mail worker: run provision',
      'pg_cron is not there: run extensions',
      'pg_net is not there: run extensions',
      'the mail schedule is not installed: run schedule',
      'the one test mail to the owner has not been sent',
    ])
      expect(look.printed).toContain(part);
    expect(look.asked).toEqual([]);
    expect(look.wrote).toEqual([]);
  });
});

describe('what a release is refused without', () => {
  it.each(refusals)('%s, before asking', async (_name, world, said) => {
    const done = await run({ apply: true }, { typed: 'release staff', ...world });
    expect(done.status).toBe(1);
    expect(done.printed).toContain(said);
    expect(done.printed).toContain('nothing was changed');
    expect(done.asked).toEqual([]);
    expect(done.wrote).toEqual([]);
  });

  it('a closed first-client gate, for clients alone', async () => {
    const world = { looks: [{ clients: false }] };
    const client = await run({ only: 'client', apply: true }, world);
    expect(client.status).toBe(1);
    expect(client.printed).toContain('first-client gate still has open items');
    expect((await run({ only: 'staff' }, world)).status).toBe(0);
  });

  it('room today for what waited, when it is to be sent; any number is held back', async () => {
    const world = { waiting: [[NOTICES]], looks: [{ leftToday: 2 }] };
    const sent = await run({ sendWaiting: true }, world);
    expect(sent.status).toBe(1);
    expect(sent.printed).toContain('3 mails waited and today has room for 2');
    expect((await run({ sendWaiting: false }, world)).status).toBe(0);
    const fits = await run({ sendWaiting: true }, { waiting: [[NOTICES]] });
    expect(fits.status).toBe(0);
    expect(fits.printed).toContain('What waited IS SENT: up to 3 mails.');
    expect(fits.printed).toContain('That leaves 14 for anything new today.');
  });
});
