// SPDX-License-Identifier: AGPL-3.0-only
//
// #3824: `OPS_ASTRO_WORKER_INTERVAL_MS` is the pause between two passes. Empty,
// it is the ordinary five seconds; misspelt, or too long for a timer to hold, it
// stops the start by name, before the worker signs in. Both once meant no pause
// at all, which helps bring on the limit the API then refuses the worker for.

import { afterEach, expect, it, vi } from 'vitest';
import type { Transport } from '../../apps/cli/client.ts';
import { main } from '../../apps/worker/main.ts';
import { streamText } from '../support/console-text.ts';
import { SIGN_IN_SETTINGS } from '../support/stand-in-gotrue.ts';

const INTERVAL = 'OPS_ASTRO_WORKER_INTERVAL_MS';

afterEach(() => {
  vi.restoreAllMocks();
});

/** The worker against an API that always refuses its delegation: ten passes, then it ends. */
async function run(interval: string | undefined) {
  const pauses: unknown[] = [];
  const printed: string[] = [];
  vi.spyOn(globalThis, 'setTimeout').mockImplementation(((done: () => void, pause?: number) => {
    pauses.push(pause);
    queueMicrotask(done);
    return 0;
  }) as unknown as typeof setTimeout);
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  vi.spyOn(process.stderr, 'write').mockImplementation((text: string | Uint8Array) => {
    printed.push(streamText(text));
    return true;
  });
  const transport = vi.fn<Transport>(() =>
    Promise.resolve(
      Response.json(
        { refused: true, code: 'DELEGATION_NOT_LIVE', names: [], fixes: [] },
        { status: 401 },
      ),
    ),
  );
  const signIn = vi.fn(() =>
    Promise.resolve(Response.json({ access_token: 'made-up-bearer', expires_in: 3_600 })),
  );
  const code = await main(
    [],
    {
      OPS_ASTRO_BUSINESS: 'alpha',
      ...SIGN_IN_SETTINGS,
      OPS_ASTRO_DELEGATION: 'made-up-delegation',
      ...(interval === undefined ? {} : { [INTERVAL]: interval }),
    },
    async () => await Promise.resolve('sent'),
    { transport: () => transport, signIn: signIn as unknown as typeof fetch },
  );
  return { code, pauses, printed: printed.join(''), signIn, transport };
}

it.each([
  ['unset', undefined, 5_000],
  ['empty', '', 5_000],
  ['set', '250', 250],
  ['zero, which a test uses', '0', 0],
])('%s, the pause between passes is its own', async (_name, value, pause) => {
  const ran = await run(value);
  expect(ran.code).toBe(1);
  expect(ran.pauses).toStrictEqual(Array.from({ length: 9 }, () => pause));
});

it.each(['5s', '5,000', '-1', ' ', 'NaN', '1e3', '2147483648'])(
  'a misspelt %j is refused by name at start, and nothing is asked',
  async (value) => {
    const ran = await run(value);
    expect(ran.code).toBe(2);
    expect(ran.printed).toMatch(new RegExp(`^worker: ${INTERVAL} is [^\\n]+\\n$`, 'u'));
    expect(ran.signIn).not.toHaveBeenCalled();
    expect(ran.transport).not.toHaveBeenCalled();
    expect(ran.pauses).toStrictEqual([]);
  },
);
