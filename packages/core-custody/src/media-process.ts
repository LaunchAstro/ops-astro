// SPDX-License-Identifier: AGPL-3.0-only
import { startCustody, type CustodyConfig, type ProcessCustody } from './custody.ts';
import type { ObjectCall } from './custody-object.ts';

export interface MediaCustody {
  readonly object: ObjectCall;
  stop(): Promise<void>;
}

/** A timed-out generation is killed; no queued call survives into its replacement. */
export async function startMediaCustody(
  config: CustodyConfig,
  start: typeof startCustody = startCustody,
): Promise<MediaCustody> {
  let active: Promise<ProcessCustody> | undefined = Promise.resolve(await start(config));
  let stopped = false;
  return {
    object: async (ref, op, operands, deadlineAt) => {
      if (stopped || Date.now() >= deadlineAt) return { kind: 'refused', code: 'SEND_LAPSED' };
      const generation = (active ??= start(config));
      let child: ProcessCustody;
      try {
        child = await generation;
      } catch {
        if (active === generation) active = undefined;
        return { kind: 'lost' };
      }
      if (stopped) return { kind: 'lost' };
      const outcome = await child.object(ref, op, operands, deadlineAt);
      if (outcome.kind === 'expired' || outcome.kind === 'lost') {
        child.kill();
        if (active === generation) active = undefined;
      }
      return outcome;
    },
    stop: async () => {
      stopped = true;
      const generation = active;
      active = undefined;
      if (generation !== undefined) {
        const child = await generation;
        child.kill();
        await child.stop();
      }
    },
  };
}
