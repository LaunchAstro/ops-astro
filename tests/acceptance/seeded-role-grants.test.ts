// SPDX-License-Identifier: AGPL-3.0-only
//
// FR1-DBTEST #62: the seeded roles against the command surface, and the
// acceptance cast against the seeded roles.
//
// Twice a surface action the seeded roles lacked (settings:manage, then
// task:decide) passed the in-process matrix and was found only over HTTP
// against the live stack (scripts/local-seed.mjs, the comments on those two
// lines). The matrix grants from tests/acceptance/cast.ts, not from the seed,
// so nothing in the suite read the seed's table. This reads it.
//
// The seed runs on import, so its table lives in scripts/local-seed-roles.ts,
// which declares it and runs nothing, and is imported from there.

import { describe, expect, it } from 'vitest';
import { GRANTS_BY_ROLE } from '../../scripts/local-seed-roles.ts';
import { GRANTABLE_KEYS } from '../../packages/core-wire/src/permission-keys.ts';
import { SECTION_PAIRS } from './cast-section-pairs.ts';
import { COMMAND_SURFACE } from '../../packages/core-wire/src/surface.ts';
import { ADMIN_ACTIONS, ADMIN_COLLECTIONS, ADMIN_EXTRA_PAIRS, MEMBER_ACTIONS } from './cast.ts';

type Pair = readonly [collection: string, action: string];

const roles: Readonly<Record<string, readonly Pair[]>> = GRANTS_BY_ROLE;
const held = (role: string): readonly string[] =>
  (roles[role] ?? []).map(([collection, action]) => `${collection}:${action}`).toSorted();

/**
 * What each declaration asks the grant model about. `preset.plan` takes
 * `manage` on the family the request names (surface.ts), and the seeded
 * family is `task`. `session.capabilities` asks about nothing: it reports
 * what the caller holds. `conversation.read` asks its own rule (the owner, or
 * the read-any grant `conversation:read`, which no role holds on install), so
 * its declared pair is deliberately seeded to nobody; `conversation.list`
 * asks its own rule too (`conversation:write`, the caller's own only), and so
 * does `conversation.allowance` (AW-04), the team's only, and `conversation.models`
 * (CS-7.30), the owner's own;
 * nor do `client.list` (C32) and `client.board` (#2932), which answer the clients
 * the caller's grants reach,
 * nor `record.get` (#2642), which reads a client's record where those grants reach it,
 * nor `service.list` (#2703), the business's services for a caller holding any grant,
 * nor `client_tag.list`, its client tags, read the same way,
 * nor `time.team` (#3660, owner decision Q77), refused inside the read: by role to anyone
 * but an owner or admin, then by task read to one whose grants reach no task.
 */
const NOT_SEEDED = new Set([
  'session.capabilities',
  'conversation.read',
  'conversation.list',
  'conversation.allowance',
  'conversation.models',
]);
const ASKS_NOTHING: ReadonlySet<string> = new Set([
  'session.capabilities',
  'client.board',
  'client.list',
  'record.get',
  'enquiry.list',
  'service.list',
  'client_tag.list',
  'time.team',
]);
// A `self` row (the inbox) asks no grant either: it answers about the caller's own rows.
const asked = COMMAND_SURFACE.filter(
  // The `self` operations ask about nothing either: the caller's own account
  // (C23) or own rows (the inbox), which every signed-in person holds.
  (each) =>
    !NOT_SEEDED.has(each.name) && !ASKS_NOTHING.has(each.name) && each.authorisedOn !== 'self',
)
  .map((each) =>
    each.name === 'preset.plan' ? 'task:manage' : `${each.collection}:${each.action}`,
  )
  .filter((pair, index, all) => all.indexOf(pair) === index)
  .toSorted();

describe('the seeded roles', () => {
  it('reads the seed table', () => {
    expect(Object.keys(roles).toSorted()).toStrictEqual(['admin', 'external', 'member', 'none']);
  });

  it('gives the seeded admin every grant a declaration on the surface asks for', () => {
    expect(asked.length).toBeGreaterThan(0);
    // Bar `operations:manage`, the operator's key (S0-1 G1): the operator cast member holds it
    // alone and no role has it by default, so the seeded admin is no operator. S0-5's gate
    // commands ask it too, so the operator moves the gate. Bar `questionnaire:write` too, a
    // client login's own key at its client (#2715): the client answers, never a teammate.
    expect(asked.filter((pair) => !held('admin').includes(pair))).toStrictEqual([
      'operations:manage',
      'questionnaire:write',
    ]);
  });

  it('gives the seeded member exactly what docs/local/PROOFS.md says it holds', () => {
    expect(held('member')).toStrictEqual([
      'chat:comment',
      'person:read',
      'settings:read',
      'task:assign',
      'task:read',
      'task:write',
    ]);
  });

  it('gives no grant to the none and external roles', () => {
    expect(held('none')).toStrictEqual([]);
    expect(held('external')).toStrictEqual([]);
  });
});

describe('the acceptance cast against the seed', () => {
  // cast.ts names the difference and PROOFS.md records it; this pins it, so
  // the next difference is a red case rather than a sentence nobody reread.
  it('differs from the seeded member only by task:comment added and chat:comment and the two reads left out', () => {
    const cast = MEMBER_ACTIONS.map((action) => `task:${action}`).toSorted();
    expect(cast.filter((pair) => !held('member').includes(pair))).toStrictEqual(['task:comment']);
    expect(held('member').filter((pair) => !cast.includes(pair))).toStrictEqual([
      'chat:comment',
      'person:read',
      'settings:read',
    ]);
  });

  it('gives the fixture admin every grant the seeded admin holds but run:write', () => {
    const cast = new Set([
      ...ADMIN_COLLECTIONS.flatMap((collection) =>
        ADMIN_ACTIONS.map((action) => `${collection}:${action}`),
      ),
      ...ADMIN_EXTRA_PAIRS.map(([collection, action]) => `${collection}:${action}`),
    ]);
    // The one difference (ORCH38): a fixture admin holds no run, so its
    // pickups mint the task delegation the agent suites pin.
    expect(held('admin').filter((pair) => !cast.has(pair))).toStrictEqual(['run:write']);
  });
});

describe('the section acceptance fixtures', () => {
  it('holds only keys in the grantable catalogue', () => {
    const keys = SECTION_PAIRS.map(([collection, action]) => `${collection}:${action}`);
    expect(keys.filter((key) => !GRANTABLE_KEYS.includes(key))).toEqual([]);
  });
});
