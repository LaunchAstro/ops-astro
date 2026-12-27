// SPDX-License-Identifier: AGPL-3.0-only
//
// How the named owner's command (#4075) opens the recovery login's one
// connection, and how it tells that a replaced paper opens nothing.

import type { RecoveryCalls, RecoveryWorld } from './owner-recovery.ts';

/**
 * What Postgres answers when the login's one connection is in use, or the whole server is full,
 * which it says before it looks at the password; and when a password is wrong.
 */
export const TAKEN = '53300';
const WRONG = '28P01';
export const NOT_LET_IN =
  'The database did not let the recovery login in. Check the password and the network.';
export const STILL_TAKEN =
  'The recovery login\'s one connection is still taken, or the database is full. If neither is so by your doing, somebody else may have the recovery password: run the set-up with "renew".';
const TRIES = 15;

export const codeOf = (error: unknown): unknown =>
  (error as { readonly code?: unknown } | null)?.code;

/** Opens; tried again for fifteen seconds when, and only when, the one connection is taken. */
export async function openPatiently(
  world: RecoveryWorld,
  password: string,
): Promise<RecoveryCalls> {
  for (let tried = 0; ; tried += 1) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- one try after another
      return await world.open(password);
    } catch (error) {
      if (codeOf(error) !== TAKEN || tried === TRIES) throw error;
      if (tried === 0) world.say('The one connection is taken. Trying again for fifteen seconds.');
      // oxlint-disable-next-line no-await-in-loop
      await world.pause(1000);
    }
  }
}

/** Says why it stopped, with the code for it. */
export const stopped = (world: RecoveryWorld, line: string, code = 1): number => {
  world.say(line);
  return code;
};

const PAPER = /^(?:[a-z2-9]{5}-){5}[a-z2-9]{5}$/u;
const red = (line: string): string => `\u001B[31m${line}\u001B[0m`;

/** `old`: a replaced paper's password must be refused. Let in, or told only that it is busy, it is not. */
export async function oldIsShut(world: RecoveryWorld): Promise<number> {
  const password = await world.askHidden('The OLD recovery password');
  if (!PAPER.test(password))
    return stopped(world, 'That is not written as a paper password is. Nothing was tried.');
  // A slip would be refused too, and the paper then destroyed.
  if ((await world.askHidden('The same once more')) !== password)
    return stopped(world, 'Not the same twice. Nothing was tried.');
  const answer = await world.open(password).then(
    async (calls) => {
      await calls.close().catch(() => null);
      return 'in';
    },
    (error: unknown) => codeOf(error),
  );
  if (answer === WRONG) {
    world.say(
      'Refused, as an old paper should be. A good new paper is refused too for a while after',
    );
    return stopped(
      world,
      'a "renew": destroy this one only if "check" let you in with the NEW paper just before.',
      0,
    );
  }
  if (answer !== 'in' && answer !== TAKEN)
    return stopped(world, 'Not known: the database gave no clear answer. Run "old" again.');
  world.say(
    red(
      answer === TAKEN
        ? 'THE OLD PASSWORD MAY STILL BE LET IN: it was not refused. Or the database is full.'
        : 'THE OLD PASSWORD IS STILL LET IN.',
    ),
  );
  world.say(red('Whoever has that paper can still ask for a reset. Keep it locked away, wait ten'));
  world.say(
    red('minutes and run "old" again. If it is let in then too, run the set-up with "renew"'),
  );
  world.say(red('and try both old papers with "old". Destroy each only once it is refused.'));
  return 1;
}
