// SPDX-License-Identifier: AGPL-3.0-only
//
// The named owner's own command for a lost authenticator (#4075), run by hand
// at a plain Terminal on the machine it is installed on: `check` says whether
// the way back stands, `reset` asks for it and waits for what became of it,
// `old` tries a replaced paper, which must open nothing.
//
// It holds nothing secret and is installed where only root may change it
// (`scripts/build-owner-recovery.mjs`), as somebody who could change it could read
// what is typed. It asks for two passwords, both typed: the recovery login's,
// then the owner's own, tried at the sign-in service, whose login must be the
// one named at set-up. That second check is this command's alone: the
// database knows only the first. Neither goes over a line that is not encrypted
// to a server that has proved its name (`unsafeLine`). Neither password is kept, printed or sent
// anywhere else, and no error's text is shown, since it can carry one.

import { createHash } from 'node:crypto';
import { unsafeLine } from './owner-recovery-line.ts';
import {
  codeOf,
  NOT_LET_IN,
  oldIsShut,
  openPatiently,
  STILL_TAKEN,
  stopped,
  TAKEN,
} from './owner-recovery-open.ts';

/** Written at set-up beside the command, by root. Nothing in it is secret. */
export interface RecoverySettings {
  /**
   * The database's address with the recovery login's name and no password, and
   * `?sslmode=verify-full` anywhere but on a loopback.
   */
  readonly database: string;
  readonly issuer: string;
  /** The hosted project's publishable key, sent as `apikey`; empty on a loopback. */
  readonly projectKey: string;
  /** SHA-256 of the named login's subject. */
  readonly subjectDigest: string;
}

export interface RecoveryState {
  readonly refusal: string | null;
  readonly last: string;
  /** Whether a mail will tell the owner of a reset: `on`, `off` or `no-address`. */
  readonly mail: string;
}

/** The two calls of the recovery login, over one connection. */
export interface RecoveryCalls {
  state(): Promise<RecoveryState>;
  ask(): Promise<string>;
  close(): Promise<void>;
}

/** Everything outside this file, so each step is tried without a terminal or a network. */
export interface RecoveryWorld {
  readonly settings: RecoverySettings;
  readonly environment: Readonly<Record<string, string | undefined>>;
  readonly terminal: boolean;
  /** Paths of the command, its settings and its Node that somebody other than root may change. */
  readonly changeable: () => readonly string[];
  /** Whether the certificate the database is proved by is installed beside the command. */
  readonly certificate: boolean;
  readonly say: (line: string) => void;
  readonly askHidden: (label: string) => Promise<string>;
  readonly askPlain: (label: string) => Promise<string>;
  readonly open: (password: string) => Promise<RecoveryCalls>;
  readonly fetch: typeof globalThis.fetch;
  readonly pause: (ms: number) => Promise<void>;
}

const REFUSALS: Readonly<Record<string, string>> = {
  'not-named': 'No owner is named here. Run the set-up.',
  'provider-step-owed':
    'Your last reset is recorded, but the sign-in service has not taken the second step off yet. It is tried every minute.',
  'recovered-lately': 'A reset was carried out in the last 24 hours, so none can be asked for now.',
  'already-asked': 'A reset was asked for in the last ten minutes and is still waiting.',
  'not-an-active-owner': 'The named login no longer belongs to an active owner. Run the set-up.',
  'login-in-a-second-business':
    'The named login is live in a second business, so it cannot be reset here.',
  'no-second-step': 'The named login has no finished second step, so there is nothing to reset.',
};
const inWords = (refusal: string): string =>
  REFUSALS[refusal] ?? 'The database gave a reason this command does not know.';

const MAIL: Readonly<Record<string, string>> = {
  on: 'A mail to your address on record will tell you when a reset is carried out.',
  off: 'No mail will come: delivery is switched off. Nothing will tell you of a reset but this command.',
  'no-address': 'No mail will come: you have no confirmed address on record.',
};
const mailInWords = (mail: string): string =>
  MAIL[mail] ?? 'Whether a mail will come is not known: do not count on one.';

const CONFIRM = 'RESET';
const TICK_MS = 5000;
/** The worker looks once a minute; three minutes is three looks. */
const TAKEN_WITHIN = 36;
const DONE_WITHIN = 60;

/**
 * Why it will not start, in order; nothing has been typed yet. As installed it is started with an
 * empty environment but for the few names `run` hands on, so a password there is neither seen nor
 * refused; the look is for a start by any other way.
 */
export function notHere(world: RecoveryWorld): string | undefined {
  const { environment } = world;
  if (!world.terminal) return 'Run this at a real terminal.';
  if (['TMUX', 'STY', 'HERDR_ENV', 'HERDR_PANE'].some((name) => (environment[name] ?? '') !== ''))
    return 'Run this in a plain Terminal window, not inside herdr, tmux or screen.';
  if (Object.keys(environment).some((name) => /PASSWORD|PGPASS|DATABASE_/iu.test(name)))
    return 'A password or database setting is in the environment. Open a new Terminal window.';
  const changeable = world.changeable();
  return changeable.length === 0
    ? unsafeLine(world.settings, world.certificate)
    : `Not safe to type a password: others may change ${changeable.join(', ')}. Install it again.`;
}

/** Whether `password` signs the named login in. The half-made sign-in is ended at once. */
export async function provesOwner(
  world: RecoveryWorld,
  email: string,
  password: string,
): Promise<'yes' | 'no' | 'another-login' | 'no-answer'> {
  const { issuer, projectKey, subjectDigest } = world.settings;
  const base = issuer.replace(/\/+$/u, '');
  const headers = {
    'content-type': 'application/json',
    ...(projectKey === '' ? {} : { apikey: projectKey }),
  };
  try {
    const answer = await world.fetch(`${base}/token?grant_type=password`, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
      headers,
      body: JSON.stringify({ email, password }),
    });
    if (answer.status === 400) return 'no';
    if (!answer.ok) return 'no-answer';
    const body = (await answer.json()) as {
      readonly access_token?: unknown;
      readonly user?: { readonly id?: unknown };
    };
    const { access_token: token, user } = body;
    if (typeof token !== 'string' || typeof user?.id !== 'string') return 'no-answer';
    await world
      .fetch(`${base}/logout?scope=local`, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
        headers: { ...headers, authorization: `Bearer ${token}` },
      })
      .catch(() => null);
    const digest = createHash('sha256').update(user.id, 'utf8').digest('hex');
    return digest === subjectDigest ? 'yes' : 'another-login';
  } catch {
    return 'no-answer';
  }
}

const PROOF = {
  no: 'The sign-in service refused that email and password.',
  'another-login': 'That login is not the one named at set-up.',
  'no-answer': 'The sign-in service did not answer. Nothing was asked for. Try again.',
} as const;

/** Waits for the worker, then for the sign-in service, and says which of them is owed. */
async function follow(world: RecoveryWorld, calls: RecoveryCalls): Promise<number> {
  for (let tick = 0; tick < DONE_WITHIN; tick += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one look every five seconds
    const { last } = await calls.state();
    if (last === 'done') {
      world.say(
        'Done. Wait one minute, sign in with your password, and set up the new phone at once.',
      );
      world.say('Until you do, your password alone opens your account.');
      world.say('Then make a new recovery password: run the set-up with "renew".');
      return 0;
    }
    if (last === 'lapsed' || (last === 'asked' && tick >= TAKEN_WITHIN)) {
      world.say('Asked, not done: the worker has not taken it. It lapses ten minutes after it was');
      world.say('asked for and changes nothing after that. See that the endings worker runs.');
      return 1;
    }
    if (tick === 0) world.say('Asked. The worker looks once a minute.');
    // oxlint-disable-next-line no-await-in-loop
    await world.pause(TICK_MS);
  }
  world.say(inWords('provider-step-owed'));
  world.say('Run "check" later: it says when it is done.');
  return 1;
}

/** The owner's own password, then `check`'s answer or the one request, over an open login. */
async function proven(
  world: RecoveryWorld,
  calls: RecoveryCalls,
  mode: 'check' | 'reset',
): Promise<number> {
  const email = await world.askPlain('Your sign-in email');
  const proof = await provesOwner(world, email.trim(), await world.askHidden('Your own password'));
  if (proof !== 'yes') return stopped(world, PROOF[proof]);
  const { refusal, last, mail } = await calls.state();
  if (mode === 'check') {
    if (last === 'done') world.say('The last reset is done.');
    if (refusal !== 'not-named') world.say(mailInWords(mail));
    if (refusal !== null) return stopped(world, inWords(refusal));
    return stopped(world, 'Ready: the way back stands. Nothing was changed.', 0);
  }
  if (refusal !== null) return stopped(world, inWords(refusal));
  world.say('This takes your second sign-in step off and signs you out everywhere.');
  world.say(mailInWords(mail));
  if ((await world.askPlain(`Type ${CONFIRM} to go on`)).trim() !== CONFIRM)
    return stopped(world, 'Nothing was changed.');
  const said = await calls.ask();
  return said === 'asked' ? await follow(world, calls) : stopped(world, inWords(said));
}

/** `check`, `reset` or `old`; the exit code. Every line it says is one written here. */
export async function ownerRecovery(
  world: RecoveryWorld,
  args: readonly string[],
): Promise<number> {
  const [mode] = args;
  if (args.length !== 1 || (mode !== 'check' && mode !== 'reset' && mode !== 'old'))
    return stopped(world, 'Say "check", "reset" or "old", and nothing else.', 2);
  const why = notHere(world);
  if (why !== undefined) return stopped(world, why, 2);
  if (mode === 'old') return await oldIsShut(world);
  let calls: RecoveryCalls;
  try {
    calls = await openPatiently(world, await world.askHidden('Recovery password'));
  } catch (error) {
    return stopped(world, codeOf(error) === TAKEN ? STILL_TAKEN : NOT_LET_IN);
  }
  world.say('The database was reached. Nothing was changed.');
  try {
    return await proven(world, calls, mode);
  } catch {
    return stopped(world, 'The database stopped answering. Run "check" to see where it stands.');
  } finally {
    await calls.close().catch(() => null);
  }
}
