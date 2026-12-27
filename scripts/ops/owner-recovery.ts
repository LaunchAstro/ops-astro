// SPDX-License-Identifier: AGPL-3.0-only
//
// The named owner's own command for a lost authenticator (#4075), run by hand
// at a plain Terminal on the machine it is installed on: `check` says whether
// the way back stands, `reset` asks for it and waits for what became of it.
//
// It holds nothing secret and is installed where only root may change it
// (`owner-recovery-install.ts`), as somebody who could change it could read
// what is typed. It asks for two passwords, both typed: the recovery login's,
// then the owner's own, tried at the sign-in service, whose login must be the
// one named at set-up. That second check is this command's alone: the
// database knows only the first. Neither password is kept, printed or sent
// anywhere else, and no error's text is shown, since it can carry one.

import { createHash } from 'node:crypto';

/** Written at set-up beside the command, by root. Nothing in it is secret. */
export interface RecoverySettings {
  /** The database's address with the recovery login's name and no password. */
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

const CONFIRM = 'RESET';
const TICK_MS = 5000;
/** The worker looks once a minute; three minutes is three looks. */
const TAKEN_WITHIN = 36;
const DONE_WITHIN = 60;

/** Why it will not start, in order; nothing has been typed yet. */
export function notHere(world: RecoveryWorld): string | undefined {
  const { environment } = world;
  if (!world.terminal) return 'Run this at a real terminal.';
  if (['TMUX', 'STY', 'HERDR_ENV', 'HERDR_PANE'].some((name) => (environment[name] ?? '') !== ''))
    return 'Run this in a plain Terminal window, not inside herdr, tmux or screen.';
  if (Object.keys(environment).some((name) => /PASSWORD|PGPASS|DATABASE_/iu.test(name)))
    return 'A password or database setting is in the environment. Open a new Terminal window.';
  const changeable = world.changeable();
  return changeable.length === 0
    ? undefined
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

/** Says why it stopped, with the code for it. */
const stopped = (world: RecoveryWorld, line: string, code = 1): number => {
  world.say(line);
  return code;
};

/** The owner's own password, then `check`'s answer or the one request, over an open login. */
async function proven(
  world: RecoveryWorld,
  calls: RecoveryCalls,
  mode: 'check' | 'reset',
): Promise<number> {
  const email = await world.askPlain('Your sign-in email');
  const proof = await provesOwner(world, email.trim(), await world.askHidden('Your own password'));
  if (proof !== 'yes') return stopped(world, PROOF[proof]);
  const { refusal, last } = await calls.state();
  if (mode === 'check') {
    if (last === 'done') world.say('The last reset is done.');
    if (refusal !== null) return stopped(world, inWords(refusal));
    return stopped(world, 'Ready: the way back stands. Nothing was changed.', 0);
  }
  if (refusal !== null) return stopped(world, inWords(refusal));
  world.say('This takes your second sign-in step off and signs you out everywhere.');
  if ((await world.askPlain(`Type ${CONFIRM} to go on`)).trim() !== CONFIRM)
    return stopped(world, 'Nothing was changed.');
  const said = await calls.ask();
  return said === 'asked' ? await follow(world, calls) : stopped(world, inWords(said));
}

/** `check` or `reset`; the exit code. Every line it says is one written here. */
export async function ownerRecovery(
  world: RecoveryWorld,
  args: readonly string[],
): Promise<number> {
  const [mode] = args;
  if (args.length !== 1 || (mode !== 'check' && mode !== 'reset'))
    return stopped(world, 'Say "check" or "reset", and nothing else.', 2);
  const why = notHere(world);
  if (why !== undefined) return stopped(world, why, 2);
  let calls: RecoveryCalls;
  try {
    calls = await world.open(await world.askHidden('Recovery password'));
  } catch {
    return stopped(
      world,
      'The database did not let the recovery login in. Check the password and the network.',
    );
  }
  try {
    return await proven(world, calls, mode);
  } catch {
    return stopped(world, 'The database stopped answering. Run "check" to see where it stands.');
  } finally {
    await calls.close().catch(() => null);
  }
}
