// SPDX-License-Identifier: AGPL-3.0-only
//
// Which grants let a caller make a call, as discovery (`reachableBy`) lists it. Discovery only
// describes: no door and no handler reads this file, so a line here admits nobody.
//
// A row's `authority` and `authorisedOn` give the rule for most calls (`declared`). The calls
// whose own handler asks something else are in `EXCEPTIONS`, each with what that handler asks.
// `tests/commands/discovery-matches-admission.test.ts` asks the real doors and handlers and
// fails when the two differ.
//
// What grants alone cannot say is left out: being a conversation's or a group's creator, a
// correction's approver, or a new task filed under a map whose grant covers it.

import type { CommandName } from './command-names.ts';
import type { CommandDeclaration } from './surface-declaration.ts';

export type HeldAt = 'business' | 'party' | 'record';

/** One grant: its key, or any key at all when null, held at one of these scopes. */
export interface Need {
  readonly key: string | null;
  readonly at: readonly HeldAt[];
}

/** Grants that together admit a call; none at all when empty. */
export type Way = readonly Need[];

/** The ways in for each kind of caller: any one admits, and no way at all is nobody. */
export interface DiscoveryRule {
  /** A person with a membership. */
  readonly member: readonly Way[];
  /** A person without one, such as a client's login. */
  readonly outsider: readonly Way[];
  readonly agent: readonly Way[];
  /** The only member roles it is served to; every member's when absent. */
  readonly roles?: readonly string[];
}

const ANYWHERE: readonly HeldAt[] = ['business', 'party', 'record'];
const AT_CLIENT: readonly HeldAt[] = ['business', 'party'];
const ON_TASK: readonly HeldAt[] = ['business', 'record'];

const on = (key: string | null, at: readonly HeldAt[]): Need => ({ key, at });
const wide = (key: string): Need => on(key, ['business']);

const ANYONE: readonly Way[] = [[]];
const NOBODY: readonly Way[] = [];
const ANY_GRANT: readonly Way[] = [[on(null, ANYWHERE)]];
/** Reading one task: a grant at its client reaches it for a member (`clientTaskRead`). */
const READS_TASK = on('task:read', ANYWHERE);

type Exception = Partial<DiscoveryRule>;
const people = (...ways: readonly Way[]): Exception => ({ member: ways, outsider: ways });
/** Served to members alone: the handler answers anyone else as for a thing they cannot see. */
const team = (...ways: readonly Way[]): Exception => ({ member: ways, outsider: NOBODY });
/** Members on the declared rule, and nobody else. */
const TEAM_ONLY: Exception = { outsider: NOBODY };
const AGENTS_ONLY: Exception = { member: NOBODY, outsider: NOBODY };
/** An agent's Docs call is asked of the one task its delegation is on. */
const docs = (key: string): Exception => ({ agent: [[on(key, ANYWHERE)]] });

const EXCEPTIONS: Readonly<Partial<Record<CommandName, Exception>>> = {
  // About the caller alone, asked no grant.
  'session.person': people([]),
  'session.portal': people([]),
  'agent.mine': people([]),

  // Asked by the scopes the caller holds the key at, inside the read.
  'secret.list': people([on('custody:manage', ANYWHERE)]),
  'connection.fleet': people([on('connection:read', ANYWHERE)]),
  'connection.signal': people([on('connection:read', ANYWHERE)]),
  'connection.graduation': people([on('connection:read', ANYWHERE)]),
  'gate.pending': people([on('task:decide', ON_TASK)]),
  'live_correction.list': people([on('run:write', ANYWHERE)]),
  'live_correction.read': team([on('run:write', ANYWHERE)]),
  'live_correction.receipts': team([on('run:write', ANYWHERE)]),
  'review.read': team([on('review:read', ANYWHERE)]),
  'review.list': team([on('review:read', ANYWHERE)]),
  'review.picture': team([on('review:read', ANYWHERE)]),
  'task.bin': team([on('task:decide', ON_TASK)]),
  'task.board': team([READS_TASK]),
  'task.search': team([READS_TASK]),
  'map.list': team([READS_TASK]),
  'definition.attribution': team([READS_TASK]),

  // The business's costs, or the clients' it is held at: a grant on one task reads none.
  'finance.agent_costs': people([on('finance:read', AT_CLIENT)]),
  'finance.skill_costs': people([on('finance:read', AT_CLIENT)]),

  // Asked at the client the request names.
  'client_login.get': people([on('access:share', AT_CLIENT)]),
  'questionnaire.handoff': team([on('questionnaire:manage', AT_CLIENT)]),
  'voice_pack.feedback': team([on('questionnaire:manage', AT_CLIENT)]),
  'voice_pack.page': team([on('questionnaire:manage', AT_CLIENT)]),
  'client.ai_permission': {
    member: [[on(null, AT_CLIENT)]],
    outsider: [[on('questionnaire:read', AT_CLIENT)]],
  },
  'record.get': team([on(null, AT_CLIENT)]),
  'enquiry.list': team([on(null, AT_CLIENT)]),
  'service.list': team([on(null, AT_CLIENT)]),
  'client_tag.list': team([on(null, AT_CLIENT)]),
  'client.board': team([on(null, ANYWHERE)]),

  // The owner's own conversation, or the read-any grant over its scope.
  'conversation.read': team([wide('conversation:write')], [on('conversation:read', ANYWHERE)]),
  'conversation.list': TEAM_ONLY,
  'conversation.allowance': TEAM_ONLY,
  'conversation.models': TEAM_ONLY,

  // Either key alone: one's own under the first, anyone's under the second.
  'credential.list': people([wide('credential:write')], [wide('access:manage')]),
  'credential.revoke': people([wide('credential:write')], [wide('access:manage')]),

  // The plan asks `manage` on the family it names, and tasks are the family installed.
  'preset.plan': people([wide('task:manage')]),

  // The team's own.
  'chat.channels': TEAM_ONLY,
  'chat.conversations': TEAM_ONLY,
  'chat.messages': TEAM_ONLY,
  'map.frontier': TEAM_ONLY,
  'map.view': TEAM_ONLY,
  'onboarding.read': TEAM_ONLY,
  'task.execution': TEAM_ONLY,
  'task.ledger': TEAM_ONLY,
  'task.mentionable': TEAM_ONLY,
  'task.receipt': TEAM_ONLY,
  'task.todos': TEAM_ONLY,
  // One's own unread, which no key acting for a person reads (#4058).
  'task.unread': { ...TEAM_ONLY, agent: NOBODY },
  'team.list': TEAM_ONLY,
  // Who is timing what, for an owner or admin over the tasks they may read.
  'time.team': { ...team([READS_TASK]), roles: ['owner', 'admin'] },
  'trace.read': team([on('operations:read', ON_TASK), READS_TASK]),

  // A second key, asked by the handler after the door.
  'live_correction.request': { member: [[on('run:write', AT_CLIENT), READS_TASK]] },
  'onboarding.start': { member: [[wide('record:write'), wide('task:write')]] },
  'task.cancel': { member: [[on('task:decide', ON_TASK), on('task:write', ON_TASK)]] },
  'task.duplicate': { member: [[READS_TASK, on('task:write', AT_CLIENT)]] },
  'task.propose': { member: [[READS_TASK, on('task:write', ON_TASK)]] },
  'task.restart': {
    member: [[on('task:decide', ON_TASK), READS_TASK, on('task:write', ON_TASK)]],
  },
  'time.log': { member: [[wide('time:write'), READS_TASK]] },
  'time.start': { member: [[wide('time:write'), READS_TASK]] },

  // Asked at a scope its `authorisedOn` does not say.
  'delegation.revoke': { member: [[on('task:manage', ANYWHERE)]] },
  'grant.revoke': { member: [[on('task:manage', ANYWHERE)]] },
  'run.end_at_budget_stop': { member: [[on('gate:decide', ANYWHERE)]] },
  'run.top_up': { member: [[on('billing:decide', ANYWHERE)]] },
  'task.accept_plan': { member: [[on('task:decide', ON_TASK)]] },
  'task.decide': { member: [[on('task:decide', ON_TASK)]] },
  // A teammate removes any reference; a client's login removes its own.
  'reference.remove': {
    member: [[on('questionnaire:manage', AT_CLIENT)]],
    outsider: [[on('questionnaire:write', AT_CLIENT)]],
  },

  // A client's own login makes this choice, never the team.
  'client.set_ai_permission': { member: NOBODY },
  // Nor a client's review of its own voice pack (#2740).
  'voice_review.verdict': { member: NOBODY },
  'voice_review.feedback': { member: NOBODY },
  'voice_review.request_refinement': { member: NOBODY },
  'voice_review.finish': { member: NOBODY },

  // A run's worker makes these on the agent prefix; a person is refused.
  'model.call': AGENTS_ONLY,
  'review.record_run_review': AGENTS_ONLY,
  'run.child_handback': { ...AGENTS_ONLY, agent: [[on('run:write', ANYWHERE)]] },
  'run.delegate_child': AGENTS_ONLY,
  'run.end': AGENTS_ONLY,
  'task.take_launch': AGENTS_ONLY,

  // Outside a delegation's one task: only a credential's business-wide key reaches it.
  'task.request_delete': { agent: [[wide('task:write')]] },

  'docs.create_folder': docs('docs:write'),
  'docs.create_page': docs('docs:write'),
  'docs.page': docs('docs:read'),
  'docs.tree': docs('docs:read'),
  'docs.update_page': docs('docs:write'),
};

/** The scopes that answer a person's grant check of this `authorisedOn`. */
const SCOPES: Readonly<Record<CommandDeclaration['authorisedOn'], readonly HeldAt[]>> = {
  business: ['business'],
  claim: ON_TASK,
  record: ON_TASK,
  self: ANYWHERE,
  target: AT_CLIENT,
};

/** The rule the row itself declares: every key, at the scope its check is asked about. */
function declared(row: CommandDeclaration, authority: readonly string[]): DiscoveryRule {
  if (authority.length === 0) {
    // A write on one's own rows asks no grant; a read is served to a holder of some live grant.
    const own = row.kind === 'write' && row.authorisedOn === 'self' ? ANYONE : ANY_GRANT;
    return { member: own, outsider: own, agent: own };
  }
  const every = (at: readonly HeldAt[]): Way => authority.map((key) => on(key, at));
  const asked = every(SCOPES[row.authorisedOn]);
  return {
    member: [
      asked.map((need) =>
        row.authorisedOn === 'record' && need.key === 'task:read' ? READS_TASK : need,
      ),
    ],
    outsider: [asked],
    // A delegation's keys are held on its one task or client, whichever row they answer.
    agent: [every(row.authorisedOn === 'business' ? ['business'] : ANYWHERE)],
  };
}

export function discoveryOf(row: CommandDeclaration, authority: readonly string[]): DiscoveryRule {
  return { ...declared(row, authority), ...EXCEPTIONS[row.name] };
}
