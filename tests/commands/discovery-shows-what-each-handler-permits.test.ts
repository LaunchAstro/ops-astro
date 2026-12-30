// SPDX-License-Identifier: AGPL-3.0-only
//
// Discovery (`reachableBy`) lists what a caller's grants let them call: the ticket's cases,
// each with its answer written here from the handler's own rule. `discovery-matches-admission`
// asks the handlers themselves.

import { describe, expect, it } from 'vitest';
import {
  buildCatalogue,
  reachableBy,
  type CommandName,
  type HeldGrant,
} from '../../packages/core-wire/src/index.ts';

const ROWS = buildCatalogue([]);

const at = (kind: HeldGrant['scope']['kind'], ...keys: string[]): HeldGrant[] =>
  keys.map((key) => ({ key, scope: { kind, id: kind === 'business' ? null : 'one' } }));

/** The commands a person holding `grants` is shown; a member of the business unless said. */
const shown = (grants: readonly HeldGrant[], member = true): readonly CommandName[] =>
  reachableBy(ROWS, { kind: 'person', member, grants }).map((one) => one.command);

const shownTo = (role: string | null, grants: readonly HeldGrant[]): readonly CommandName[] =>
  reachableBy(ROWS, { kind: 'person', member: role !== null, role, grants }).map(
    (one) => one.command,
  );

const shownToAgent = (grants: readonly HeldGrant[]): readonly CommandName[] =>
  reachableBy(ROWS, { kind: 'agent', grants }).map((one) => one.command);

describe('a call the handler permits is listed', () => {
  it.each([
    ['secret.list', 'custody:manage'],
    ['connection.fleet', 'connection:read'],
    ['connection.signal', 'connection:read'],
    ['connection.graduation', 'connection:read'],
    ['finance.skill_costs', 'finance:read'],
    ['finance.agent_costs', 'finance:read'],
    ['review.list', 'review:read'],
    ['live_correction.list', 'run:write'],
    ['questionnaire.handoff', 'questionnaire:manage'],
    ['voice_pack.feedback', 'questionnaire:manage'],
    ['voice_pack.page', 'questionnaire:manage'],
    ['client_login.get', 'access:share'],
    ['task.board', 'task:read'],
    ['map.list', 'task:read'],
    ['definition.attribution', 'task:read'],
  ] as const)('%s for a holder of %s at one client', (command, key) => {
    expect(shown(at('party', key))).toContain(command);
  });

  it.each([
    ['gate.pending', 'task:decide'],
    ['task.bin', 'task:decide'],
    ['task.board', 'task:read'],
    ['map.list', 'task:read'],
    ['definition.attribution', 'task:read'],
  ] as const)('%s for a holder of %s on one task', (command, key) => {
    expect(shown(at('record', key))).toContain(command);
  });
});

describe('a call either of its keys, or none, permits is listed', () => {
  it('conversation.read for an owner holding only conversation:write, and for a read-any holder at any scope', () => {
    expect(shown(at('business', 'conversation:write'))).toContain('conversation.read');
    expect(shown(at('business', 'conversation:read'))).toContain('conversation.read');
    expect(shown(at('party', 'conversation:read'))).toContain('conversation.read');
    expect(shown(at('record', 'conversation:read'))).toContain('conversation.read');
  });

  it('a signed-in person with no grant is shown the reads about themselves, and no other read', () => {
    const reads = shown([]).filter(
      (name) => ROWS.find((row) => row.command === name)?.kind === 'read',
    );
    expect(reads.toSorted()).toEqual(['agent.mine', 'session.person', 'session.portal']);
  });

  it('credential.list and credential.revoke for either of their two keys alone', () => {
    for (const key of ['credential:write', 'access:manage']) {
      expect(shown(at('business', key))).toEqual(
        expect.arrayContaining(['credential.list', 'credential.revoke']),
      );
    }
  });

  it('preset.plan for a manager of tasks', () => {
    expect(shown(at('business', 'task:manage'))).toContain('preset.plan');
  });

  it('an agent holding docs keys on its one task is shown the Docs calls, and a helper its handback', () => {
    expect(shownToAgent(at('record', 'docs:read', 'docs:write'))).toEqual(
      expect.arrayContaining(['docs.tree', 'docs.page', 'docs.create_page', 'docs.update_page']),
    );
    expect(shownToAgent(at('record', 'run:write'))).toContain('run.child_handback');
  });
});

describe('a call the handler refuses is not listed', () => {
  it('no person is shown the calls only a run or a client login makes', () => {
    const everything = at(
      'business',
      ...new Set(ROWS.flatMap((row) => row.authority.concat(row.permissionKey))),
    );
    const names = shown(everything);
    for (const command of [
      'model.call',
      'run.end',
      'run.delegate_child',
      'run.child_handback',
      'task.take_launch',
      'review.record_run_review',
      'client.set_ai_permission',
      'voice_review.verdict',
      'voice_review.feedback',
      'voice_review.request_refinement',
      'voice_review.finish',
    ]) {
      expect(names, command).not.toContain(command);
    }
  });
});

describe('a call a narrower grant does not reach is not listed', () => {
  it('a finance:read grant on one task reads no costs', () => {
    const names = shown(at('record', 'finance:read'));
    expect(names).not.toContain('finance.skill_costs');
    expect(names).not.toContain('finance.agent_costs');
  });

  it('an agent on its one task is not shown a request to delete, and a business-wide key is', () => {
    expect(shownToAgent(at('record', 'task:write'))).not.toContain('task.request_delete');
    expect(shownToAgent(at('business', 'task:write'))).toContain('task.request_delete');
  });

  it('a holder of preset:manage is not shown preset.plan', () => {
    expect(shown(at('business', 'preset:manage'))).not.toContain('preset.plan');
  });

  it('a task write or decide grant at one client reaches no task, so no task write is shown', () => {
    const names = shown(at('party', 'task:write', 'task:decide', 'task:comment'));
    for (const command of [
      'task.update',
      'task.comment',
      'task.delete',
      'task.decide',
      'task.pickup',
    ]) {
      expect(names, command).not.toContain(command);
    }
  });
});

describe('a call the handler refuses for its second key or its standing is not listed', () => {
  it('a conversation:write grant at one client reads and lists no conversation', () => {
    const names = shown(at('party', 'conversation:write'));
    expect(names).not.toContain('conversation.read');
    expect(names).not.toContain('conversation.list');
  });

  it('a second key the handler asks is needed too', () => {
    for (const [command, own, second] of [
      ['time.start', 'time:write', 'task:read'],
      ['time.log', 'time:write', 'task:read'],
      ['task.propose', 'task:write', 'task:read'],
      ['task.cancel', 'task:decide', 'task:write'],
      ['onboarding.start', 'record:write', 'task:write'],
      ['live_correction.request', 'run:write', 'task:read'],
      ['trace.read', 'operations:read', 'task:read'],
    ] as const) {
      expect(shown(at('business', own)), command).not.toContain(command);
      expect(shown(at('business', own, second)), command).toContain(command);
    }
  });

  it('a person outside the business is not shown the team’s own reads', () => {
    const names = shown(at('record', 'task:read'), false);
    expect(names).toContain('task.read');
    for (const command of [
      'task.execution',
      'task.mentionable',
      'map.view',
      'task.search',
      'client.board',
      'service.list',
    ]) {
      expect(names, command).not.toContain(command);
    }
  });
});

describe('who is timing what is listed to an owner or admin who may read a task', () => {
  it.each(['owner', 'admin'])('an %s holding task:read at any scope is shown it', (role) => {
    for (const kind of ['business', 'party', 'record'] as const) {
      expect(shownTo(role, at(kind, 'task:read')), kind).toContain('time.team');
    }
  });

  it.each(['owner', 'admin'])('an %s who may read no task is not', (role) => {
    expect(shownTo(role, [])).not.toContain('time.team');
    expect(shownTo(role, at('business', 'time:read', 'time:write'))).not.toContain('time.team');
  });

  it('any other member, a person outside the business and an unstated role are not', () => {
    const grants = at('business', 'task:read', 'time:read');
    for (const role of ['member', 'a role added later', null]) {
      expect(shownTo(role, grants), String(role)).not.toContain('time.team');
    }
    expect(shown(grants)).not.toContain('time.team');
  });
});
