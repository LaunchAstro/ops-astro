// SPDX-License-Identifier: AGPL-3.0-only
//
// The named owner's command (#4075) without a terminal, a database or a
// network: where it will not start, what it asks, whom it takes for the owner,
// what it says while a request waits, and that no password is ever said.

import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import {
  ownerRecovery,
  type RecoveryCalls,
  type RecoveryState,
  type RecoveryWorld,
} from '../../scripts/ops/owner-recovery.ts';
import { unsafeLine } from '../../scripts/ops/owner-recovery-line.ts';

const SUBJECT = '00000000-0000-4000-8000-0000000000aa';
const SETTINGS = {
  database: 'postgresql://recovery@127.0.0.1/x',
  issuer: 'https://identity.invalid/auth/v1',
  projectKey: '',
  subjectDigest: createHash('sha256').update(SUBJECT).digest('hex'),
};
const FAR = 'postgresql://recovery@example.test:5432/x';
const TYPED = { recovery: 'made-up-recovery-word', own: 'made-up-own-word' };

interface Options {
  readonly states?: readonly RecoveryState[];
  readonly said?: string;
  readonly subject?: string;
  readonly status?: number;
  readonly confirm?: string;
  readonly world?: Partial<RecoveryWorld>;
}

const READY: RecoveryState = { refusal: null, last: 'none', mail: 'on', worker: 'ready' };

const DONE: readonly RecoveryState[] = [{ ...READY, refusal: 'recovered-lately', last: 'done' }];

/** The recovery login's two calls, answering `options`' states one after another. */
function callsFor(options: Options, did: string[]): RecoveryCalls {
  const states = [...(options.states ?? [READY])];
  return {
    state: async () => {
      did.push('state');
      return await Promise.resolve((states.length > 1 ? states.shift() : states[0]) ?? READY);
    },
    ask: async () => {
      did.push('ask');
      return await Promise.resolve(options.said ?? 'asked');
    },
    close: async () => {
      did.push('close');
      await Promise.resolve();
    },
  };
}

/** The sign-in service: the password grant as `options` say, and the sign-out. */
const service =
  (options: Options, did: string[]): typeof globalThis.fetch =>
  async (input) => {
    const path = new URL(String(input)).pathname;
    did.push(path);
    if (path.endsWith('/logout')) return await Promise.resolve(new Response(null, { status: 204 }));
    const body = { access_token: 'made-up-token', user: { id: options.subject ?? SUBJECT } };
    return await Promise.resolve(Response.json(body, { status: options.status ?? 200 }));
  };

/** One run: its exit code, what it said, and every call it made, in order. */
async function run(mode: string, options: Options = {}) {
  const lines: string[] = [];
  const did: string[] = [];
  const answers: Readonly<Record<string, string>> = { 'Your sign-in email': 'o@example.test' };
  const code = await ownerRecovery(
    {
      settings: SETTINGS,
      environment: { TERM: 'xterm' },
      terminal: true,
      changeable: () => [],
      certificate: false,
      say: (line) => void lines.push(line),
      askHidden: async (label) => {
        did.push(`hidden ${label}`);
        return await Promise.resolve(label === 'Recovery password' ? TYPED.recovery : TYPED.own);
      },
      askPlain: async (label) =>
        await Promise.resolve(answers[label] ?? options.confirm ?? 'RESET'),
      open: async () => await Promise.resolve(callsFor(options, did)),
      fetch: service(options, did),
      pause: async () => await Promise.resolve(),
      ...options.world,
    },
    [mode],
  );
  const words = lines.join('\n');
  for (const secret of [TYPED.recovery, TYPED.own, 'made-up-token']) {
    expect(words).not.toContain(secret);
  }
  return { code, words, did };
}

it('reset asks once and says done only when the sign-in service is done', async () => {
  const { code, words, did } = await run('reset', {
    states: [
      READY,
      { refusal: 'already-asked', last: 'asked', mail: 'on', worker: 'ready' },
      { refusal: 'provider-step-owed', last: 'recorded', mail: 'on', worker: 'ready' },
      { refusal: 'recovered-lately', last: 'done', mail: 'on', worker: 'ready' },
    ],
  });
  expect(code).toBe(0);
  expect(did.filter((each) => each === 'ask')).toHaveLength(1);
  expect(did.indexOf('/auth/v1/logout')).toBeLessThan(did.indexOf('ask'));
  expect(words).toContain('Done. Wait one minute');
  expect(did.at(-1)).toBe('close');
});

it('a recorded reset the service has not finished is never called done', async () => {
  const { code, words } = await run('reset', {
    states: [
      READY,
      { refusal: 'provider-step-owed', last: 'recorded', mail: 'on', worker: 'ready' },
    ],
  });
  expect(code).toBe(1);
  expect(words).not.toContain('Done.');
  expect(words).toContain('has not taken the second step off yet');
});

it('a request nobody takes is said to be asked and not done', async () => {
  const { code, words } = await run('reset', {
    states: [READY, { refusal: 'already-asked', last: 'asked', mail: 'on', worker: 'ready' }],
  });
  expect(code).toBe(1);
  expect(words).toContain('Asked, not done');
});

it('check changes nothing', async () => {
  const ready = await run('check');
  expect(ready.code).toBe(0);
  expect(ready.did).not.toContain('ask');
  const not = await run('check', {
    states: [{ refusal: 'no-second-step', last: 'none', mail: 'on', worker: 'ready' }],
  });
  expect(not.code).toBe(1);
  expect(not.words).toContain('nothing to reset');
});

it('check is green on the word of the worker alone, and says what is wrong for every other', async () => {
  const ready = await run('check');
  expect([ready.code, ready.words]).toEqual([0, expect.stringContaining('Ready: the worker')]);
  expect(ready.words).toContain('Only a real reset proves the whole way');
  for (const [worker, words] of [
    ['silent', 'has said nothing in the last five minutes'],
    ['lapsed', 'your last request was not carried out'],
    ['act-failed', 'tried your last request and failed'],
    ['no-audit-key', 'its key for the record of a reset is missing'],
    ['wrong-audit-key', 'is not the one placed here'],
    ['helper-silent', 'the function that takes the second step off'],
    ['a word of tomorrow', 'a reason this command does not know'],
  ] as const) {
    const states = [{ ...READY, last: worker === 'lapsed' ? 'lapsed' : 'none', worker }];
    // oxlint-disable-next-line no-await-in-loop -- one run after another
    const { code, words: said } = await run('check', { states });
    expect(code, worker).toBe(1);
    expect(said).toContain('NOT READY');
    expect(said).toContain(words);
    expect(said).not.toContain('Ready: the worker');
    // The last door stays open: it is said, and it is asked all the same.
    // oxlint-disable-next-line no-await-in-loop
    const reset = await run('reset', { states: [...states, ...DONE] });
    expect([reset.code, reset.did.includes('ask')], worker).toEqual([0, true]);
    expect(reset.words).toContain(words);
    expect(reset.words).toContain('within ten minutes of now it lapses');
  }
});

it('with a silent helper it says before the typed word that a reset is done by half', async () => {
  const half = 'If you still have your old phone, stop here';
  const harmless = 'a request that is not carried out changes nothing';
  const stopped = await run('reset', {
    states: [{ ...READY, worker: 'helper-silent' }],
    confirm: 'no',
  });
  expect(stopped.did).not.toContain('ask');
  expect(stopped.words).toContain(half);
  expect(stopped.words).not.toContain(harmless);
  const keyless = await run('reset', {
    states: [{ ...READY, worker: 'no-audit-key' }],
    confirm: 'no',
  });
  expect(keyless.words).toContain(harmless);
  expect(keyless.words).not.toContain(half);
});

it('nothing is asked for without the owner’s own password, the named login and the typed word', async () => {
  for (const options of [
    { status: 400 },
    { status: 503 },
    { subject: '00000000-0000-4000-8000-0000000000bb' },
    { confirm: 'yes' },
    { states: [{ refusal: 'recovered-lately', last: 'done', mail: 'on', worker: 'ready' }] },
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one run after another
    const { code, did } = await run('reset', options);
    expect(code, JSON.stringify(options)).toBe(1);
    expect(did, JSON.stringify(options)).not.toContain('ask');
  }
});

it('it does not start, and asks for no password, where one could be read or taken from', async () => {
  for (const world of [
    { terminal: false },
    { environment: { TMUX: '/tmp/x' } },
    { environment: { HERDR_ENV: '1' } },
    { environment: { OPS_ASTRO_PASSWORD: 'x' } },
    { environment: { DATABASE_ADMIN_URL: 'x' } },
    { changeable: () => ['/Library/x/owner-recovery.mjs'] },
    { settings: { ...SETTINGS, issuer: 'http://identity.invalid/auth/v1' } },
    { settings: { ...SETTINGS, database: `${FAR}?sslmode=verify-full` } },
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one run after another
    const { code, did } = await run('reset', { world });
    expect(code).toBe(2);
    expect(did).toEqual([]);
  }
  expect((await run('both')).code).toBe(2);
});

it('no password is asked for over a line that is not encrypted to a server that proves its name', () => {
  const line = (over: Partial<typeof SETTINGS>, certificate = true) =>
    unsafeLine({ ...SETTINGS, ...over }, certificate);
  for (const database of [
    FAR,
    `${FAR}?sslmode=require`,
    `${FAR}?sslmode=disable`,
    `${FAR}?sslmode=verify-full&sslmode=disable`,
    `${FAR}?sslmode=verify-full&host=other.example.test`,
    `${FAR}?ssl=verify-full`,
    `${FAR.replace('5432', '6543')}?sslmode=verify-full`,
    'postgresql://recovery@127.0.0.1/x?host=db.example.test',
    'postgresql://recovery@127.0.0.1,db.example.test/x?sslmode=verify-full',
    'postgresql://recovery@localhost/x',
    'postgresql://recovery:made-up@example.test/x?sslmode=verify-full',
    'postgresql://db.example.test/x?sslmode=verify-full',
    '',
  ]) {
    expect(line({ database }), database).toMatch(/^The database's address/u);
  }
  expect(line({ database: `${FAR}?sslmode=verify-full` }, false)).toContain('database-ca.crt');
  expect(line({ database: `${FAR}?sslmode=verify-full` })).toBeUndefined();
  expect(line({}, false)).toBeUndefined();
  for (const issuer of ['http://identity.invalid/auth/v1', 'http://127.0.0.1.example.test', '']) {
    expect(line({ issuer }), issuer).toContain('not https');
  }
  expect(line({ issuer: 'http://127.0.0.1:9999' })).toBeUndefined();
});

it('it says whether a mail will come, in check and before the typed word', async () => {
  for (const [mail, words] of [
    ['on', 'No mail was tried'],
    ['stalled', 'Do not count on a mail'],
    ['off', 'No mail will come: delivery is switched off'],
    ['no-address', 'No mail will come: you have no confirmed address'],
  ] as const) {
    const states = [{ refusal: null, last: 'none', mail, worker: 'ready' }];
    // oxlint-disable-next-line no-await-in-loop -- one run after another
    expect((await run('check', { states })).words).toContain(words);
    // oxlint-disable-next-line no-await-in-loop
    const stopped = await run('reset', { states, confirm: 'no' });
    expect(stopped.words).toContain(words);
    expect(stopped.did).not.toContain('ask');
  }
});

it('it tries again only while the one connection is taken, and says so', async () => {
  const opening = (codes: readonly string[]) => {
    const left = [...codes];
    let tries = 0;
    const open = async () => {
      tries += 1;
      const code = left.shift();
      if (code !== undefined) throw Object.assign(new Error('made up'), { code });
      return await Promise.resolve(callsFor({}, []));
    };
    return { open, tries: () => tries };
  };
  const once = opening(['53300', '53300']);
  const freed = await run('check', { world: { open: once.open } });
  expect([freed.code, once.tries()]).toEqual([0, 3]);
  expect(freed.words).toContain('The one connection is taken');
  expect(freed.words).toContain('The database was reached. Nothing was changed.');
  const always = opening(Array.from({ length: 40 }, () => '53300'));
  const taken = await run('check', { world: { open: always.open } });
  expect([taken.code, always.tries()]).toEqual([1, 16]);
  expect(taken.words).toContain('somebody else may have the recovery password');
  for (const code of ['28P01', 'XX000', 'CONNECT_TIMEOUT']) {
    const other = opening([code]);
    // oxlint-disable-next-line no-await-in-loop -- one run after another
    expect((await run('check', { world: { open: other.open } })).code).toBe(1);
    expect(other.tries(), code).toBe(1);
  }
});

it('an old paper is shut only when the database refuses its password; let in, it is said in red', async () => {
  const PAPER = 'abcde-fghjk-mnpqr-stuvw-xyz23-45678';
  const tried = async (code: string | undefined, ...typed: readonly string[]) => {
    let opened = 0;
    const words = [...typed];
    const answer = await run('old', {
      world: {
        askHidden: async () => await Promise.resolve(words.shift() ?? PAPER),
        open: async () => {
          opened += 1;
          if (code !== undefined) throw Object.assign(new Error('made up'), { code });
          return await Promise.resolve(callsFor({}, []));
        },
      },
    });
    expect(answer.words).not.toContain(PAPER);
    return { ...answer, opened };
  };
  const shut = await tried('28P01');
  expect(shut.code).toBe(0);
  expect(shut.words).toContain('only if "check" let you in with the NEW paper');
  for (const [code, words] of [
    [undefined, 'IS STILL LET IN.'],
    ['53300', 'MAY STILL BE LET IN: it was not refused.'],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one run after another
    const still = await tried(code);
    expect(still.code).toBe(1);
    expect(still.words).toContain(`\u001B[31mTHE OLD PASSWORD ${words}`);
    expect(still.words).toContain('run "old" again');
    expect(still.words).toContain('run the set-up with "renew"');
  }
  const unknown = await tried('XX000');
  expect([unknown.code, unknown.words]).toEqual([1, expect.stringContaining('Not known')]);
  const mistyped = await tried('28P01', 'made-up');
  expect([mistyped.code, mistyped.opened]).toEqual([1, 0]);
  const slip = await tried('28P01', PAPER, PAPER.replace('abcde', 'abcdf'));
  expect([slip.code, slip.opened]).toEqual([1, 0]);
  expect(slip.words).toContain('Not the same twice');
});
