// SPDX-License-Identifier: AGPL-3.0-only
// The visual harness points the API at a closed port. These typed answers
// let the screens draw made-up records at their usual addresses.
import type {
  AgentMineResult,
  AllowanceResult,
  CapabilitiesResult,
  CommandRefusal,
  InboxCountResult,
  InboxReadResult,
  InternalTaskRead,
  PersonListResult,
  QueueResult,
  SessionPersonResult,
  SettingsReadResult,
  TagListResult,
  TaskBoardResult,
  TaskSearchResult,
  TaskTodosResult,
  TeamListResult,
} from '../../packages/core-wire/src/index.ts';
import type { BrowserContext, Route } from 'playwright';
import type { ReadName } from '../../apps/web/src/operations/read-names.ts';
import { ACCESS_READS, HARBOUR, MERIDIAN, MIA, NATHAN, OPERATIONS } from './made-up-access.ts';
import { AI_PERMISSION_READS } from './made-up-ai-permission.ts';
import { AGENT_READS } from './made-up-agent.ts';
import { BIN_READS } from './made-up-bin.ts';
import { CLIENT_BOARD } from './made-up-client-board.ts';
import { CLIENT_READS, HARBOUR_WEBSITE } from './made-up-client-record.ts';
import { DOCS_READS } from './made-up-docs.ts';
import { AUTOMATION_HISTORY, AUTOMATION_REGISTRY } from './made-up-automations.ts';
import { CHAT_READS, messagesOf } from './made-up-chat.ts';
import { CONNECTION_READS } from './made-up-connections.ts';
import { COST_READS } from './made-up-costs.ts';
import { EXECUTION, RECEIPT } from './made-up-data.ts';
import { publishedLegal, SESSIONS } from './made-up-page-reads.ts';
import { DETAIL, LEDGER, STATE, TAGS, TASKS, TODOS } from './made-up-rows.ts';
import { REVIEW_READS, pictureOf } from './made-up-review.ts';
import { SECRET_LIST } from './made-up-secrets.ts';
import { TIME_READS } from './made-up-time.ts';
import { WAYFINDER_READS } from './made-up-wayfinder.ts';
export { TASKS } from './made-up-rows.ts';

/** One business setting as `settings.read` answers it, last written by Nathan. */
const setting = (key: string, value: number | boolean, revision: number) => ({
  key,
  value,
  valueType: typeof value === 'boolean' ? ('boolean' as const) : ('numeric' as const),
  updatedAt: '2026-09-20T00:00:00.000Z',
  updatedByActorId: NATHAN.personId,
  revision,
});

const READS = {
  'task.board': {
    ok: true,
    tasks: TASKS,
    changedAt: '2026-09-25T04:00:00.000Z',
    viewer: NATHAN.personId,
    owed: 0,
  } satisfies TaskBoardResult,
  'task.read': {
    ok: true,
    task: DETAIL,
    states: Object.values(STATE),
  } satisfies InternalTaskRead,
  'task.todos': { ok: true, todos: TODOS } satisfies TaskTodosResult,
  'tag.list': { ok: true, tags: TAGS } satisfies TagListResult,
  'person.list': { ok: true, persons: [NATHAN, MIA] } satisfies PersonListResult,
  'task.mentionable': { ok: true, persons: [NATHAN, MIA] } satisfies PersonListResult,
  'settings.read': {
    ok: true,
    settings: [
      setting('four_eyes_threshold', 500, 2),
      setting('client_sign_off_required', true, 1),
      setting('conversation_window_days', 30, 1),
      setting('retention_window_days', 365, 1),
    ],
    planningCap: { limitMinor: 5000, currency: 'AUD', set: false },
  } satisfies SettingsReadResult,
  // The person's own store (MP-2-11a): no appearance, so the capture's colour
  // scheme draws; two dismissals no page draws, so the reset has a count.
  'preference.read': {
    ok: true,
    preferences: { 'tips.dismissed': { 'agency:settings#one': 1, 'agency:settings#two': 1 } },
  },
  // The person's own agents (Assign to AI): one, so Settings draws a row to rename.
  'agent.mine': {
    ok: true,
    agents: [{ agentId: 'a-agent', name: 'Drafting helper' }],
  } satisfies AgentMineResult,
  'session.capabilities': {
    ok: true,
    personId: NATHAN.personId,
    businessKey: 'alpha',
    grants: [
      { collection: 'tasks', action: 'read' },
      { collection: 'tasks', action: 'write' },
      { collection: 'settings', action: 'manage' },
      { collection: 'custody', action: 'manage' },
    ],
  } satisfies CapabilitiesResult,
  'task.queue': { ok: true, queue: [], alerts: [], outages: [] } satisfies QueueResult,
  'task.execution': EXECUTION,
  'task.receipt': { ok: true, ...RECEIPT },
  'inbox.read': {
    ok: true,
    inbox: [
      {
        id: 'i-1',
        reason: 'decision',
        workState: 'open',
        access: 'readable',
        owed: true,
        counted: true,
        raisedAt: '2026-09-25T22:00:00.000Z',
        closedAt: null,
        seenAt: null,
        lastDelivery: 'delivered',
        task: { key: 'T-9', title: 'Sign off the Meridian ad run rate, 29% over budget' },
        client: MERIDIAN,
      },
      {
        id: 'i-2',
        reason: 'assignment',
        workState: 'open',
        access: 'readable',
        owed: true,
        counted: true,
        raisedAt: '2026-09-25T20:30:00.000Z',
        closedAt: null,
        seenAt: '2026-09-25T21:00:00.000Z',
        lastDelivery: 'delivered',
        task: { key: 'T-13', title: 'Approve the four review replies before they go out' },
        client: HARBOUR,
      },
      {
        id: 'i-3',
        reason: 'run_finished',
        workState: 'open',
        access: 'readable',
        owed: false,
        counted: false,
        raisedAt: '2026-09-25T18:10:00.000Z',
        closedAt: null,
        seenAt: null,
        lastDelivery: 'delivered',
        task: { key: 'T-17', title: 'Shopping feed clean-up' },
      },
    ],
  } satisfies InboxReadResult,
  'inbox.count': { ok: true, owed: 2 } satisfies InboxCountResult,
  'session.person': { ok: true, person: { name: NATHAN.name } } satisfies SessionPersonResult,
  'session.portal': { ok: true, portal: null },
  'team.list': {
    ok: true,
    you: NATHAN.personId,
    people: [
      { personId: NATHAN.personId, name: NATHAN.name, availability: null },
      { personId: MIA.personId, name: MIA.name, availability: { state: 'away', reason: 'Leave' } },
    ],
  } satisfies TeamListResult,
  'task.ledger': LEDGER,
  'task.search': {
    ok: true,
    hits: TASKS.slice(0, 3).map(({ id, key, title }) => ({ id, key, title })),
  } satisfies TaskSearchResult,
  ...ACCESS_READS,
  'operations.read': OPERATIONS,
  ...AGENT_READS,
  'conversation.allowance': {
    ok: true,
    allowance: {
      set: false,
      currency: 'AUD',
      limitMinor: 5000,
      leftMinor: 3860,
      conversation: { spentMinor: 940, heldMinor: 200 },
    },
  } satisfies AllowanceResult,
  ...CLIENT_READS,
  'client.board': CLIENT_BOARD,
  ...AI_PERMISSION_READS,
  ...CHAT_READS,
  // Custody's keys (C31) for Settings: one set, one not, never a value.
  'secret.list': SECRET_LIST,
  // Settings ▸ Workflow triggers (C33).
  'automation.registry': AUTOMATION_REGISTRY,
  // One activation's history, as its row opens it.
  'automation.history': AUTOMATION_HISTORY,
  ...CONNECTION_READS,
  ...COST_READS,
  ...REVIEW_READS,
  ...WAYFINDER_READS,
  ...BIN_READS,
  ...DOCS_READS,
  ...TIME_READS,
} as const satisfies Partial<Record<ReadName, unknown>>;

/** The reads the harness answers; a read missing here draws its "could not be read" state. */
export const MADE_UP_READS: readonly string[] = Object.keys(READS);

const EMPTY: { readonly 'task.board': TaskBoardResult; readonly 'inbox.read': InboxReadResult } = {
  'task.board': { ok: true, tasks: [], changedAt: null, viewer: NATHAN.personId, owed: 0 },
  'inbox.read': { ok: true, inbox: [] },
};

// The server's one refusal shape, under the status the register carries it at.
const REFUSAL: CommandRefusal = { refused: true, code: 'SCOPE_NOT_GRANTED', names: [], fixes: [] };

/** Request another state for named reads. Other reads keep their usual answers. */
export interface MadeUpVariant {
  /** Answered with no rows: the screen's empty state. */
  readonly empty?: readonly (keyof typeof EMPTY)[];
  /** Answered 503 with no refusal body: the server failing, "could not be read". */
  readonly unavailable?: readonly ReadName[];
  /** Refused with the server's refusal shape: the screen's denied state. */
  readonly refused?: readonly ReadName[];
  /** Never answered: the screen stays on its loading state. */
  readonly pending?: readonly ReadName[];
}

export type MadeUpAnswer = { status: number; json?: unknown } | { pending: true };

// The mockup's task page (states.json, look/task.ts) draws its task with no rank
// yet; the dock panel's mockup draws the same task ranked. task.read answers by
// the key asked for, so each screen reads the task its mockup draws.
export const MOCKUP_TASK_KEY = 'proj-meridian-hero-copy';
const UNRANKED_READ = {
  ...READS['task.read'],
  task: { ...DETAIL, rank: { number: null, score: null, calc: 'not ranked: missing ease' } },
} satisfies InternalTaskRead;

/** Command reads default to POST. The public legal pages use GET. Unknown requests fall through. */
export function madeUpAnswer(
  path: string,
  variant: MadeUpVariant = {},
  body: Readonly<
    Partial<Record<'recordId' | 'conversationId' | 'pictureId' | 'form' | 'clientId', unknown>>
  > = {},
  method = 'POST',
): MadeUpAnswer | undefined {
  const match = /^\/api\/b\/[^/]+\/(.+)$/u.exec(path);
  if (match === null) return method === 'GET' ? publishedLegal(path) : undefined;
  const rest = match[1] ?? '';
  if (rest === 'live' || rest.startsWith('live/')) return { status: 503 };
  if (method !== 'POST' || !rest.includes('/')) return undefined;
  if (rest === 'account/sessions/list') return { status: 200, json: { sessions: SESSIONS } };
  const name = rest.replace('/', '.');
  const named = (list: readonly string[] | undefined): boolean => list?.includes(name) ?? false;
  if (named(variant.pending)) return { pending: true };
  if (named(variant.unavailable)) return { status: 503 };
  if (named(variant.refused)) return { status: 403, json: REFUSAL };
  if (named(variant.empty)) return { status: 200, json: EMPTY[name as keyof typeof EMPTY] };
  const harbour = body.clientId === HARBOUR.clientId;
  if ((name === 'reference.list' || name === 'voice_pack.get') && !harbour) return undefined;
  if (name === 'questionnaire.get') {
    if (body.form === 'website_onboarding')
      return harbour ? { status: 200, json: HARBOUR_WEBSITE } : undefined;
    if (body.form !== undefined && body.form !== 'brand_voice') return undefined;
    if (body.clientId !== undefined && !harbour) return undefined;
  }
  if (name === 'task.read' && body.recordId === MOCKUP_TASK_KEY) {
    return { status: 200, json: UNRANKED_READ };
  }
  if (name === 'review.picture') return { status: 200, json: pictureOf(body.pictureId) };
  if (name === 'chat.messages') {
    const read = messagesOf(body.conversationId);
    return read === undefined ? undefined : { status: 200, json: read };
  }
  if (name in READS) return { status: 200, json: READS[name as keyof typeof READS] };
  // The person's own preference saves are kept, so a resized column stays resized.
  if (name === 'preference.save') return { status: 200, json: { recordId: null, revision: null } };
  return undefined;
}

/**
 * Public pages can load legal documents without access to the signed-in reads.
 * Playwright tries later overrides first. Unknown paths fall through and closing
 * the context ends pending reads.
 */
export async function answerMadeUp(
  context: BrowserContext,
  variant: MadeUpVariant | 'public' = {},
): Promise<void> {
  const respond = async (route: Route) => {
    const request = route.request();
    const { pathname, search } = new URL(request.url());
    const method = request.method();
    const publicPath = pathname.startsWith('/api/public/');
    const posted: unknown = !publicPath && method === 'POST' ? request.postDataJSON() : {};
    const body = typeof posted === 'object' && posted !== null ? posted : {};
    const path = publicPath ? pathname + search : pathname;
    const answer = madeUpAnswer(path, variant === 'public' ? {} : variant, body, method);
    if (answer !== undefined && 'pending' in answer) return;
    await (answer === undefined ? route.fallback() : route.fulfill(answer));
  };
  await context.route('**/api/public/**', respond);
  if (variant !== 'public') await context.route('**/api/b/**', respond);
}
