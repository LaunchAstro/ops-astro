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

const SUBJECT = '00000000-0000-4000-8000-0000000000aa';
const SETTINGS = {
  database: 'postgresql://recovery@127.0.0.1/x',
  issuer: 'http://identity.invalid/auth/v1',
  projectKey: '',
  subjectDigest: createHash('sha256').update(SUBJECT).digest('hex'),
};
const TYPED = { recovery: 'made-up-recovery-word', own: 'made-up-own-word' };

interface Options {
  readonly states?: readonly RecoveryState[];
  readonly said?: string;
  readonly subject?: string;
  readonly status?: number;
  readonly confirm?: string;
  readonly world?: Partial<RecoveryWorld>;
}

const READY: RecoveryState = { refusal: null, last: 'none' };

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
      { refusal: 'already-asked', last: 'asked' },
      { refusal: 'provider-step-owed', last: 'recorded' },
      { refusal: 'recovered-lately', last: 'done' },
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
    states: [READY, { refusal: 'provider-step-owed', last: 'recorded' }],
  });
  expect(code).toBe(1);
  expect(words).not.toContain('Done.');
  expect(words).toContain('has not taken the second step off yet');
});

it('a request nobody takes is said to be asked and not done', async () => {
  const { code, words } = await run('reset', {
    states: [READY, { refusal: 'already-asked', last: 'asked' }],
  });
  expect(code).toBe(1);
  expect(words).toContain('Asked, not done');
});

it('check changes nothing', async () => {
  const ready = await run('check');
  expect(ready.code).toBe(0);
  expect(ready.did).not.toContain('ask');
  const not = await run('check', { states: [{ refusal: 'no-second-step', last: 'none' }] });
  expect(not.code).toBe(1);
  expect(not.words).toContain('nothing to reset');
});

it('nothing is asked for without the owner’s own password, the named login and the typed word', async () => {
  for (const options of [
    { status: 400 },
    { status: 503 },
    { subject: '00000000-0000-4000-8000-0000000000bb' },
    { confirm: 'yes' },
    { states: [{ refusal: 'recovered-lately', last: 'done' }] },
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
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one run after another
    const { code, did } = await run('reset', { world });
    expect(code).toBe(2);
    expect(did).toEqual([]);
  }
  expect((await run('both')).code).toBe(2);
});
