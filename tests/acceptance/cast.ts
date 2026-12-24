// SPDX-License-Identifier: AGPL-3.0-only
//
// The cast, enrolled the way a deployment enrols people.
//
// Split out of `world.ts` because that file reached 408 changed lines, past
// the 400-line per-file cap of the time (since FU-400, about 400 lines is a
// guide for a readable file, never a gate). SPEC section 6's T1h row is the
// answer to exactly that: split the file, not the change.
//
// Everything here is written through the application role inside the tenancy
// wrapper, so a fixture that only works as a superuser fails here rather than
// passing quietly and taking a proof with it.

import { randomUUID } from 'node:crypto';
import type { FreshDatabase } from '../support/fresh-database.ts';
import {
  insertActor,
  insertLogin,
  insertMapping,
  insertMembership,
  insertPerson,
} from '../identity/fixture.ts';
import { grantTo, recordFactor, WHOLE_BUSINESS } from '../commands/fixture.ts';
import type { BusinessId, TenantQuery } from '../../packages/core-records/src/tenancy/database.ts';
import type { Action } from '../../packages/core-records/src/authority/grants.ts';
import type { VerifiedSubject } from '../../packages/core-records/src/identity/login-resolution.ts';
import type { Assurance } from '../../packages/core-records/src/identity/verified-subject.ts';
import { signBearer, TEST_ISSUER } from '../support/sign-in.ts';
import { SECTION_PAIRS } from './cast-section-pairs.ts';

/**
 * What a seeded person is, and what a seeded agent is.
 *
 * They live here rather than in `world.ts` because the enrolment functions
 * below are the only things that build them: a type declared where it is not
 * constructed is the import cycle `deps:cruise` caught when this file was
 * first split out.
 */
export interface Caller {
  /** The name the seed gives them, which is the name the matrix prints. */
  readonly name: string;
  readonly businessKey: string;
  readonly personId: string | null;
  readonly actorId: string | null;
  readonly subject: string;
  readonly presented: VerifiedSubject;
  /** A signed bearer for this subject, already minted. */
  readonly token: string;
}

export interface AgentIdentity {
  readonly subject: string;
  readonly presented: VerifiedSubject;
  readonly actorId: string;
  readonly token: string;
}

/** The issuer the acceptance tokens carry, as GoTrue stamps its own URL. */
export const ACCEPTANCE_ISSUER: string = TEST_ISSUER;

/**
 * The grants the fixture gives each role. They are not a copy of
 * `GRANTS_BY_ROLE` in the seed: the fixture member holds `task:comment` and not
 * `person:read` or `settings:read`, and the fixture admin holds every action on
 * six collections where the seed names twelve pairs. `seeded-role-grants.test.ts`
 * pins that difference and checks the seed's roles against the surface.
 *
 * `noah` is absent on purpose and that absence is the whole of case N2: a
 * member with no grant must be told `SCOPE_NOT_GRANTED` and never handed an
 * empty list, and a fixture that quietly granted him something would have
 * turned that case into a tautology.
 */
export const ADMIN_ACTIONS: readonly Action[] = [
  'read',
  'write',
  'assign',
  'comment',
  'decide',
  'share',
  'manage',
];
export const MEMBER_ACTIONS: readonly Action[] = ['read', 'write', 'assign', 'comment'];

/**
 * The collections an administrator holds authority over.
 *
 * `task` is not the whole surface any more. `person.list` asks about `person`,
 * the two settings commands about `settings`, `preset.plan` about the record
 * family it names, and AW-05's two answers about `billing` and `gate` — so an
 * administrator granted only on tasks is refused `SCOPE_NOT_GRANTED` on six
 * declarations, and a matrix built on that fixture would have recorded six
 * missing positive controls as product failures. The grant is per collection because the surface says it is.
 * `conversation` is AW-03's: the seeded admin holds `conversation:write`, so
 * the fixture's does too (and, being a fixture, every other action on it).
 */
// `gate` is also C80's: a live correction is approved as a gate decision. `run`
// is left out on purpose (ORCH38): a fixture admin's pickups then mint the task
// delegation the run-reach suites pin, and a suite that means run:write grants it.
export const ADMIN_COLLECTIONS: readonly string[] = [
  'task',
  'person',
  'settings',
  'preset',
  // `budget.top_up` asks `decide` on `billing` (T2e), as the seed's admin holds it;
  // AW-05's answers ask `decide` on `billing` and `gate`.
  'billing',
  'conversation',
  'gate',
  'access',
  // C55: the operations view and the privacy incident record, whose install
  // default is the owner and administrators. `inbox.unattended` asks
  // `operations:read` (INB-1e, C55).
  'operations',
  'privacy',
  // API-2: an agent credential, issued and revoked on the holder's own account.
  'credential',
  // C32: the client record (`record:write`), whose install default is the
  // owner and administrators.
  'record',
  // MP-2-11: the four-eyes threshold asks `spend:decide`, a money action.
  'spend',
  // Custody (C31): `custody:manage` is the owner's and administrators'.
  'custody',
  // The connector fleet (MP-14-7a): `connection:read`.
  'connection',
];

/**
 * Pairs the administrator holds beyond the collections above, one each. Client
 * access (MP-4-10) asks `access:share`, which the key catalogue gives the owner
 * and administrators; the rest of `access` is not theirs by this fixture, and
 * `ADMIN_COLLECTIONS` also sizes agent delegations, which never hold `share`.
 * Time tracking (MP-4-6) asks `time:write`, the owner's and administrators'
 * and a member's where granted; no agent reaches the `time.*` commands yet.
 * Tags (MP-4-11) ask `tag:write` for a new name in the vocabulary, the
 * owner's and administrators' and a member's where granted, and `tag:manage`
 * to archive one or bring it back (#2209), the owner's and administrators'.
 */
export const ADMIN_EXTRA_PAIRS: readonly (readonly [string, Action])[] = [
  ['access', 'share'],
  ['time', 'write'],
  ['tag', 'write'],
  ['tag', 'manage'],
  // Team conversations (C71-D): a direct message and the conversation reads.
  ['chat', 'comment'],
  // Group conversations (C71-G): renaming one and changing its members.
  ['chat', 'manage'],
  // C33: releasing a definition version, the owner's and administrators'.
  ['automation', 'manage'],
  // MP-14-10a: standing mandates and graduation, as the seed's admin holds it.
  ['mandate', 'manage'],
  // MP-14-9, MP-14-6: what agent runs cost, the key catalogue's `finance:read`.
  ['finance', 'read'],
  // A client's brand voice answers (#2715), read under the owner's and administrators' key.
  ['questionnaire', 'read'],
  // C35, C57 and Docs, in `cast-section-pairs.ts`.
  ...SECTION_PAIRS,
];

export async function tokenFor(
  subject: string,
  options: {
    readonly expiresIn?: number;
    readonly secondFactor?: boolean;
    /** When the factors were given; now by default (S0-5's step-up sweep backdates it). */
    readonly signedInAt?: number;
  } = {},
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const at = options.signedInAt ?? now;
  return await signBearer({
    sub: subject,
    aud: 'authenticated',
    iss: ACCEPTANCE_ISSUER,
    role: 'authenticated',
    exp: now + (options.expiresIn ?? 3600),
    // The first sign-in, as GoTrue stamps it: the session's 12-hour limit
    // is measured from here (C58). With `secondFactor`, the code was given
    // at the same moment, so a money action is inside C59's step-up window.
    ...(options.secondFactor === true
      ? {
          aal: 'aal2',
          amr: [
            { method: 'password', timestamp: at },
            { method: 'totp', timestamp: at },
          ],
        }
      : { amr: [{ method: 'password', timestamp: at }] }),
  });
}

/** A sign-in with the second factor, both factors given now (C59's step-up window). */
function steppedUpNow(): Assurance {
  const now = Math.floor(Date.now() / 1000);
  return { level: 'aal2', signedInAt: now, factorAt: now };
}

/** Every collection × action pair, then the extra pairs, one grant each, in that order. */
async function grantPairs(
  db: FreshDatabase,
  businessId: BusinessId,
  member: Parameters<typeof grantTo>[1],
  options: {
    readonly actions: readonly Action[];
    readonly collections: readonly string[];
    readonly extraPairs?: readonly (readonly [string, Action])[];
  },
): Promise<void> {
  const pairs = [
    ...options.collections.flatMap((collection) =>
      options.actions.map((action) => [collection, action] as const),
    ),
    ...(options.extraPairs ?? []),
  ];
  await db.app.withBusiness(businessId, async (tx: TenantQuery) => {
    for (const [collection, action] of pairs) {
      // eslint-disable-next-line no-await-in-loop -- one grant at a time reads as a list
      await grantTo(tx, member, action, WHOLE_BUSINESS, false, collection);
    }
  });
}

export async function enrolCaller(
  db: FreshDatabase,
  businessId: BusinessId,
  businessKey: string,
  name: string,
  options: {
    readonly membership: boolean;
    readonly actions: readonly Action[];
    readonly collections: readonly string[];
    /** Single pairs beyond `collections` × `actions`. */
    readonly extraPairs?: readonly (readonly [string, Action])[];
    /** Signed in with the second factor just now (C59's money step-up), the factor on record. */
    readonly secondFactor?: boolean;
  },
): Promise<Caller> {
  const subject = `${name}-${randomUUID()}`;
  const identity = await db.app.withBusiness(businessId, async (tx) => {
    const personId = await insertPerson(tx, name);
    const actorId = await insertActor(tx, personId);
    // A login with no membership is `orphan`: verified by the provider, known
    // to no business, which is `AUTH_NO_MEMBERSHIP` and not `AUTH_UNKNOWN_LOGIN`.
    if (options.membership) await insertMembership(tx, personId);
    const loginId = await insertLogin(tx, subject);
    await insertMapping(tx, loginId, personId, actorId);
    // In process, the same sign-in as the token's: the assurance its claims carry.
    const stepped = options.secondFactor === true ? { assurance: steppedUpNow() } : {};
    const presented: VerifiedSubject = { provider: 'supabase', subject, ...stepped };
    if (options.secondFactor === true) await recordFactor(tx, { personId, actorId, presented });
    return { personId, actorId, presented };
  });
  // The extra pairs too: a caller holding only them (a seeded role's bundle) has no actions.
  if (options.actions.length > 0 || (options.extraPairs?.length ?? 0) > 0) {
    await grantPairs(db, businessId, identity, options);
  }
  return {
    name,
    businessKey,
    personId: identity.personId,
    actorId: identity.actorId,
    subject,
    presented: identity.presented,
    token: await tokenFor(subject, { secondFactor: options.secondFactor === true }),
  };
}

/**
 * The agent identity, written the way `scripts/local-seed.mjs` writes it: an
 * actor of kind `agent`, a login of its own, and a row in `actor_logins` and in
 * neither person table. The address is built rather than written out, which is
 * also what keeps it out of `scripts/public-content-check.mjs`'s way.
 */
export async function enrolAgent(
  db: FreshDatabase,
  businessId: BusinessId,
  linkedBy: string,
): Promise<AgentIdentity> {
  const subject = ['agent', randomUUID()].join('-');
  const actorId = randomUUID();
  await db.app.withBusiness(businessId, async (tx) => {
    await tx.query(`insert into public.actors (business_id, id, kind) values ($1, $2, 'agent')`, [
      businessId,
      actorId,
    ]);
    const loginId = await insertLogin(tx, subject);
    await tx.query(
      `insert into public.actor_logins (business_id, id, login_id, actor_id, linked_by_actor_id)
       values ($1, $2, $3, $4, $5)`,
      [businessId, randomUUID(), loginId, actorId, linkedBy],
    );
  });
  return {
    subject,
    presented: { provider: 'supabase', subject },
    actorId,
    token: await tokenFor(subject),
  };
}
