// SPDX-License-Identifier: AGPL-3.0-only

import type { RollupFloor } from '../../apps/web/src/data/rollup-floor.ts';
import type {
  ConnectionGraduationResult,
  MandateView,
} from '../../packages/core-wire/src/index.ts';

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export function mandate(id: string, extra: Partial<MandateView> = {}): MandateView {
  return {
    id,
    clientId: 'k-a',
    classes: ['social.*'],
    refuses: false,
    ceiling: { amountMinor: 50_000, currency: 'AUD' },
    expiresAt: '2026-10-29T12:00:00Z',
    expired: false,
    label: `Sentence ${id}`,
    graduationClass: null,
    authoredBy: 'actor-1',
    createdAt: '2026-09-28T12:00:00Z',
    revision: 1,
    ...extra,
  };
}

const COMMAND = /\/(mandate|graduation)\/(file|revoke|promote|demote)$/u;

export interface Opening {
  readonly code?: string;
  readonly once?: boolean;
  readonly names?: readonly string[];
  /** Matching calls to allow before the first refusal. */
  readonly after?: number;
  readonly hold?: Promise<void>;
  readonly resendHold?: Promise<void>;
  readonly stepUp?: (code: string) => Promise<{ ok: true; sessionId: string }>;
  /** The first matching command is stored, then its answer is lost. */
  readonly lose?: RegExp;
  /** Replay each operation's first answer, withholding success until step-up. */
  readonly register?: RegExp;
  /** The sign-in is fresh only for the first registered command. */
  readonly ages?: true;
  /** Times the new factor is still ahead of the database clock after step-up. */
  readonly ahead?: number;
  readonly outage?: { down: boolean };
  readonly readRegion?: () => ConnectionGraduationResult;
  readonly rollup?: RollupFloor;
}

const STEP_UP = { refused: true, code: 'STEP_UP_REQUIRED', names: [], fixes: [] } as const;

const FLEET = {
  ok: true,
  connections: [],
  counts: { all: 0, active: 0, degraded: 0, broken: 0, clientConnections: 0 },
} as const;

function answer(
  at: string,
  refusing: () => boolean,
  code: string,
  region: ConnectionGraduationResult,
  names: readonly string[] = ['revision=4'],
): Response {
  if (at.endsWith('/connection/graduation')) return json(region);
  if (at.endsWith('/connection/fleet')) return json(FLEET);
  if (COMMAND.test(at) && refusing()) {
    return json(
      {
        refused: true,
        code,
        names,
        fixes: ['Read the region again and act on the revision it is at now.'],
      },
      409,
    );
  }
  if (COMMAND.test(at)) {
    return json({ recordId: 'm-new', revision: 1, detail: { mandateId: 'm-new' } });
  }
  return json({ refused: true, code: 'NOT_FOUND', names: [], fixes: [] }, 404);
}

function stubStore(initial: ConnectionGraduationResult): {
  readonly region: () => ConnectionGraduationResult;
  readonly keep: (at: string, body: Record<string, unknown>) => void;
} {
  const filed = new Map<string, MandateView>();
  const ended = new Set<string>();
  return {
    region: () => ({
      ...initial,
      mandates: [...initial.mandates, ...filed.values()].filter((one) => !ended.has(one.id)),
    }),
    keep: (at, body) => {
      const operation = String(body['operationId']);
      if (at.endsWith('/mandate/file') && !filed.has(operation)) {
        const id = filed.size === 0 ? 'm-new' : `m-new-${filed.size}`;
        filed.set(
          operation,
          mandate(id, { clientId: String(body['clientId']), label: String(body['label']) }),
        );
      }
      if (at.endsWith('/mandate/revoke')) ended.add(String(body['mandateId']));
    },
  };
}

function registerStub(
  opening: Opening,
  region: () => ConnectionGraduationResult,
): {
  readonly answer: (at: string, call: string) => Promise<Response | undefined>;
  readonly stepUp: NonNullable<Opening['stepUp']> | null;
} {
  const registered = new Map<string, { readonly status: number; readonly body: unknown }>();
  const asked = opening.stepUp ?? null;
  let stepped = opening.ages === true;
  let ahead = opening.ahead ?? 0;
  return {
    answer: async (at, call) => {
      if (opening.register?.test(at) !== true) return;
      const operation = String(bodyOf(call)['operationId']);
      const kept = registered.get(operation);
      // A replay waits for a fresh sign-in and for the database clock to catch up.
      if (kept?.status === 200 && (!stepped || ahead-- > 0)) return json(STEP_UP, 403);
      if (kept !== undefined) return json(kept.body, kept.status);
      if (!stepped) return json(STEP_UP, 403);
      const reply = answer(at, () => false, 'VERSION_STALE', region());
      registered.set(operation, { status: reply.status, body: await reply.clone().json() });
      if (opening.ages === true && registered.size === 1) stepped = false;
      return reply;
    },
    stepUp:
      asked &&
      (async (code) => {
        const result = await asked(code);
        stepped = true;
        return result;
      }),
  };
}

function refuser(refuse: RegExp | undefined, opening: Opening): (at: string) => boolean {
  let refused = 0;
  let matched = 0;
  return (at) =>
    refuse?.test(at) === true &&
    matched++ >= (opening.after ?? 0) &&
    (opening.once !== true || refused++ === 0);
}

const readDown = (opening: Opening, at: string): boolean =>
  opening.outage?.down === true && at.endsWith('/connection/graduation');

export function screenReplies(
  initial: ConnectionGraduationResult,
  refuse: RegExp | undefined,
  opening: Opening,
) {
  const sent: string[] = [];
  const refusing = refuser(refuse, opening);
  let lost = 0;
  let commandCount = 0;
  const stored = stubStore(initial);
  const register = registerStub(opening, stored.region);
  const fetch: typeof globalThis.fetch = async (url, init) => {
    const at = String(url);
    const call = `${at} ${String(init?.body ?? '')}`;
    sent.push(call);
    if (readDown(opening, at)) throw new TypeError('Failed to fetch');
    if (at.endsWith('/connection/graduation') && opening.readRegion !== undefined) {
      return json(opening.readRegion());
    }
    if (COMMAND.test(at)) {
      await opening.hold;
      if (++commandCount === 2) await opening.resendHold;
    }
    const reply =
      (await register.answer(at, call)) ??
      answer(
        at,
        () => refusing(at),
        opening.code ?? 'VERSION_STALE',
        stored.region(),
        opening.names,
      );
    if (COMMAND.test(at) && reply.ok) stored.keep(at, bodyOf(call));
    if (opening.lose?.test(at) === true && lost++ === 0) throw new TypeError('Failed to fetch');
    return reply;
  };
  return { sent, fetch, stepUp: register.stepUp };
}

export const commands = (sent: readonly string[]): string[] =>
  sent.filter((call) => COMMAND.test(call.slice(0, call.indexOf(' '))));

export function bodyOf(call: string | undefined): Record<string, unknown> {
  return JSON.parse(call?.slice(call.indexOf(' ') + 1) || '{}') as Record<string, unknown>;
}

export const sentTo = (sent: readonly string[], path: string): Record<string, unknown> =>
  bodyOf(commands(sent).find((call) => call.includes(path)));

export const operationsTo = (sent: readonly string[], path: string): unknown[] =>
  commands(sent)
    .filter((call) => call.includes(path))
    .map((call) => bodyOf(call)['operationId']);

export function gated(): { readonly hold: Promise<void>; readonly release: () => void } {
  const gate: { release?: () => void } = {};
  const hold = new Promise<void>((resolve) => {
    gate.release = resolve;
  });
  return { hold, release: () => gate.release?.() };
}

export function filingReplies(isDown: () => boolean) {
  const region: ConnectionGraduationResult = {
    ok: true,
    clients: [{ id: 'client-a', label: 'Client A', scopes: ['*'] }],
    rows: [],
    mandates: [],
  };
  const { hold, release } = gated();
  const filings: Record<string, unknown>[] = [];
  const stored = new Map<string, MandateView>();
  const fetch: typeof globalThis.fetch = async (url, init) => {
    if (String(url).endsWith('/connection/graduation')) {
      if (isDown()) throw new TypeError('Failed to fetch');
      return json({ ...region, mandates: [...stored.values()] });
    }
    if (String(url).endsWith('/mandate/file')) {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      filings.push(body);
      await hold;
      const operation = String(body['operationId']);
      if (!stored.has(operation)) {
        stored.set(operation, {
          id: `mandate-${stored.size + 1}`,
          clientId: 'client-a',
          classes: ['*'],
          refuses: false,
          ceiling: { amountMinor: 50_000, currency: 'AUD' },
          expiresAt: String(body['expiresAt']),
          expired: false,
          label: String(body['label']),
          graduationClass: null,
          authoredBy: 'person-a',
          createdAt: '2026-10-12T00:00:00Z',
          revision: 1,
        });
      }
      return json({ recordId: stored.get(operation)?.id, revision: 1, detail: {} });
    }
    throw new Error(`Unexpected request ${String(url)}`);
  };
  return { fetch, filings, release };
}
