// SPDX-License-Identifier: AGPL-3.0-only
//
// The worker's line to the API for #2132's proofs, over the stop world's real
// door: chosen verbs get no answer, before or after the server has served
// them, so a case can lose an answer the server committed. Every pickup and
// heartbeat is answered with the lease already due, so each pass that still
// holds the work beats it and one that let go is seen not to.

import { setTimeout as sleep } from 'node:timers/promises';
import type { Transport } from '../../apps/cli/client.ts';
import { REPLAY_LOOKUP_PATH } from '../../packages/core-connectors/src/index.ts';
import { world } from './run-stop-world.ts';

/** What the worker meets instead of an answer: the server failing, or no connection. */
export type Lost = 'a fault' | 'no connection';

/** The API as the worker reaches it. */
export interface Line {
  readonly around: (inner: Transport) => Transport;
  /** The verbs that get no answer, and what the worker meets instead. */
  readonly lost: Map<string, Lost>;
  /** The lost verbs the server serves all the same. */
  readonly served: Set<string>;
  /** Run once a verb has been answered, before the worker reads the answer. */
  readonly once: Map<string, () => void>;
  /** What the worker asked, answered or not. */
  readonly asked: string[];
}

function noAnswer(how: Lost): Response {
  if (how === 'no connection') throw new Error('no connection to the API');
  return Response.json({ error: 'bad gateway' }, { status: 502 });
}

async function dueAtOnce(answer: Response): Promise<Response> {
  if (!answer.ok) return answer;
  const body = (await answer.json()) as { readonly detail: Record<string, unknown> };
  return Response.json({ ...body, detail: { ...body.detail, expiresAt: new Date(0) } });
}

/** `long` is how long a lost verb the server serves is waited on: until it is served, or less. */
export function line(
  long: (verb: string, serving: Promise<Response>) => Promise<unknown> = async (_verb, serving) =>
    await serving,
): Line {
  const lost = new Map<string, Lost>();
  const served = new Set<string>();
  const once = new Map<string, () => void>();
  const asked: string[] = [];
  const around =
    (inner: Transport): Transport =>
    async (path, ...rest) => {
      const verb = path.split('/').slice(5).join('.');
      asked.push(verb);
      const how = lost.get(verb);
      if (how !== undefined) {
        if (served.has(verb)) await long(verb, Promise.resolve(inner(path, ...rest)));
        return noAnswer(how);
      }
      const answer = await inner(path, ...rest);
      once.get(verb)?.();
      once.delete(verb);
      return /^task\.(?:pickup|heartbeat)$/u.test(verb) ? await dueAtOnce(answer) : answer;
    };
  return { around, lost, served, once, asked };
}

/** Everything the provider was sent, but the recovery pass's question whether a call happened. */
export const sends = (): number =>
  world.provider.seen.filter((one) => one.path !== REPLAY_LOOKUP_PATH).length;

export async function until(met: () => boolean): Promise<void> {
  for (let tries = 0; tries < 400; tries += 1) {
    if (met()) return;
    // eslint-disable-next-line no-await-in-loop -- polling
    await sleep(25);
  }
  throw new Error('setup: the turn never reached the provider');
}
