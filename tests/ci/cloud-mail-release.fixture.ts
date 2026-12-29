// SPDX-License-Identifier: AGPL-3.0-only
//
// The release command over stand-ins for the database, the operator gate, the terminal and the
// sending function (cloud-mail-release-*.test.ts). The database answers what a case says it holds
// and keeps every statement that writes.

import type { AdminConnection } from '../../packages/core-records/src/index.ts';
import type { ReleaseOrder } from '../../scripts/ops/cloud-mail-look.ts';
import { runMailRelease } from '../../scripts/ops/cloud-mail-release.ts';
import type { Gate } from '../../scripts/ops/operator.ts';

/** An installation set up, tested and off. */
export const READY = {
  mode: 'off',
  classes: [] as readonly string[],
  evidence: 'the owner said so' as string | null,
  passRunning: false,
  dailyLimit: 20,
  leftToday: 17,
  test: 'delivered' as string | null,
  worker: true,
  login: true,
  cron: true,
  net: true,
  clients: true,
  reads: true,
};
export const NOTICES = {
  recipient_class: 'staff',
  kind: 'notice_at_once',
  waiting: 3,
  mails: 3,
  stopped: 0,
  oldest_minutes: 15_000,
};

const nothing = async (): Promise<void> => await Promise.resolve();
export const ADMITTED: Extract<Gate, { ok: true }> = {
  ok: true,
  operator: { personId: 'person', business: 'alpha', businessId: 'business' },
  records: '/made-up',
  recordSignIn: nothing,
  recordTestedRestore: async () => await Promise.resolve(''),
  stillOperator: nothing,
  holdingGrant: async (during) => await during(() => {}),
};

export interface World {
  /** One answer a look, the last one repeated: the second is read under the gate's lock. */
  readonly looks?: readonly Partial<typeof READY>[];
  /** What waits, one answer a count, the last one repeated. */
  readonly waiting?: readonly (readonly (typeof NOTICES)[])[];
  readonly jobs?: readonly { active: boolean; ours: boolean }[];
  /** The switch as it reads after the act; unset, what the act wrote. */
  readonly after?: { mode: string; classes: readonly string[] };
  readonly gate?: Gate;
  readonly typed?: string | undefined;
  readonly answer?: () => Response;
}

/** `list`'s next answer: each once, then the last again. */
const next = <T>(list: T[]): T | undefined => (list.length > 1 ? list.shift() : list[0]);

function database(world: World): { admin: AdminConnection; wrote: string[] } {
  const wrote: string[] = [];
  const looks = [...(world.looks ?? [{}])];
  const waiting = [...(world.waiting ?? [[]])];
  let written: object = { mode: 'off', classes: [], evidence: null };
  const answer = (text: string, parameters: readonly unknown[]): readonly unknown[] => {
    if (text.includes('"passRunning"')) return [{ ...READY, ...next(looks) }];
    if (text.includes('from cron.job')) return world.jobs ?? [{ active: true, ours: true }];
    if (text.includes('as each_one')) return next(waiting) ?? [];
    if (text.includes("set mode = 'live'"))
      written = { mode: 'live', classes: parameters[0], evidence: parameters[1] };
    if (text.includes('release_classes as classes')) return [{ ...written, ...world.after }];
    return /from public\.actors|into audit_events/u.test(text) ? [{ id: 'made-up' }] : [];
  };
  const execute = async (
    text: string,
    parameters: readonly unknown[] = [],
  ): Promise<readonly never[]> => {
    if (/^\s*(?:update|insert|with)\b/u.test(text)) wrote.push(text);
    return await Promise.resolve(answer(text, parameters) as readonly never[]);
  };
  const admin = {
    execute,
    transaction: async (body: (query: typeof execute) => Promise<unknown>) => await body(execute),
  } as unknown as AdminConnection;
  return { admin, wrote };
}

/** One run: its status, what it printed, what it asked, and every statement that wrote. */
export async function run(
  order: Partial<ReleaseOrder>,
  world: World = {},
): Promise<{ status: 0 | 1; printed: string; asked: string[]; wrote: string[] }> {
  const { admin, wrote } = database(world);
  const lines: string[] = [];
  const asked: string[] = [];
  const status = await runMailRelease(
    admin,
    { only: 'staff', sendWaiting: false, apply: false, ...order },
    {
      origin: 'https://made-up.example.test',
      gate: async () => await Promise.resolve(world.gate ?? ADMITTED),
      ask: async (question) => {
        asked.push(question);
        return await Promise.resolve(world.typed);
      },
      request: async () =>
        await Promise.resolve(world.answer?.() ?? new Response(null, { status: 401 })),
      say: (line) => lines.push(line),
    },
  );
  return { status, printed: lines.join('\n'), asked, wrote };
}
