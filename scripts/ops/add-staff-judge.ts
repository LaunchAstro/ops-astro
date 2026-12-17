// SPDX-License-Identifier: AGPL-3.0-only
//
// What the staff tool (add-staff.ts) judges, and the one transaction shape
// every step runs in. Each step, on the owner login, sets the business and
// then takes in this order: the business's access lock, exclusive as a grant
// takes it (`grantAccess`), shared for the step that calls the provider and
// grants nothing; the provider subject's lock when it binds one or
// corrects one (`lockLoginFactors`, the key sign-in and the agent login tool
// take for a subject); the address's lock (#1999 D3, `login-address.ts`),
// which every invitation writer and the agent login tool take. Then, after
// the last wait, it judges everything again: a check made in an earlier step
// is never carried across a wait.

import { payloadDigest } from '../../packages/core-digest/src/index.ts';
import { writeAuditEvent } from '../../packages/core-commands/src/commands/audit.ts';
import { effectsGate } from '../../packages/core-commands/src/commands/first-client-gate.ts';
import { heldElsewhere, lockLoginAddress } from '../../packages/core-commands/src/index.ts';
import {
  checkAuthority,
  isStaff,
  lockAccess,
  lockLoginFactors,
  type AdminConnection,
  type Database,
  type TenantQuery,
} from '../../packages/core-records/src/index.ts';
import type { DataEffects } from '../../packages/core-wire/src/index.ts';
import { Refusal } from './staging-reset.ts';

/** The connections and the business a run acts on. */
export interface Staffing {
  readonly admin: AdminConnection;
  /** The runtime login: the address lookup is the application group's (`login-address.ts`). */
  readonly runtime: Database;
  readonly businessId: string;
}

/** A named point of a run; a test's throw there is a crash at that point. */
export type At = (point: string) => Promise<void>;

/** What an admission does to the business: it gives someone access, the gate's invitation class. */
const ADMITS: DataEffects = {
  writes: ['people', 'actors', 'logins', 'memberships', 'grants'].map((kind) => ({
    kind,
    scope: 'business' as const,
  })),
  intake: [],
  outside: [],
  access: true,
};

/** The business by its key, read on the owner login; refused when none has it. */
export async function businessByKey(admin: AdminConnection, key: string): Promise<string> {
  const [owner] = await admin.execute<{ reads: boolean }>(
    'select rolsuper or rolbypassrls as reads from pg_roles where rolname = current_user',
  );
  if (owner?.reads !== true)
    throw new Refusal("DATABASE_ADMIN_URL's login cannot read every business's logins");
  const [business] = await admin.execute<{ id: string }>(
    'select id from public.businesses where key = $1',
    [key],
  );
  if (business === undefined) throw new Refusal('no business has that key');
  return business.id;
}

/** One step's transaction, its locks taken in order; a deadlock or serialisation failure retries once. */
export async function inStep<T>(
  run: Staffing,
  locks: {
    readonly address: string;
    readonly subject?: string | undefined;
    /** Shared for a step that grants nothing, so the business's chat does not wait on it. */
    readonly access?: 'shared' | undefined;
  },
  body: (tx: TenantQuery) => Promise<T>,
): Promise<T> {
  const once = async (): Promise<T> =>
    await run.admin.transaction(async (execute) => {
      await execute(`select set_config('app.business_id', $1, true)`, [run.businessId]);
      const tx: TenantQuery = {
        businessId: run.businessId,
        query: <Row>(text: string, parameters?: readonly unknown[]) =>
          execute<Row>(text, parameters),
      };
      await lockAccess(tx, locks.access);
      if (locks.subject !== undefined) await lockLoginFactors(tx, locks.subject);
      await lockLoginAddress(tx, locks.address);
      return await body(tx);
    });
  try {
    return await once();
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    if (code !== '40P01' && code !== '40001') throw error;
    return await once();
  }
}

const NOT_AUTHORISED =
  '--granted-by-person is not a staff member who signs in here holding access:share and ' +
  'access:manage over the whole business';

/**
 * The person who authorised the act: an active membership, an active person
 * actor, a live login link whose access has not ended, and `access:share`
 * and `access:manage` over the whole business, as an invitation's inviter and
 * the preset's granter need. Asked under the access lock. Their acting
 * identity, which links the login and gives the grants.
 */
export async function authoriser(tx: TenantQuery, personId: string): Promise<string> {
  const [actor] = await tx.query<{ id: string }>(
    `select a.id from public.actors a
      where a.business_id = $1 and a.person_id = $2 and a.kind = 'person' and a.active
        and exists (select 1 from public.person_logins m
          where m.business_id = a.business_id and m.person_id = a.person_id and m.active
            and not exists (select 1 from public.access_endings e
              where e.business_id = m.business_id and e.login_id = m.login_id))
      order by a.id limit 1`,
    [tx.businessId, personId],
  );
  if (actor === undefined || !(await isStaff(tx, personId))) throw new Refusal(NOT_AUTHORISED);
  const subjects = [
    { kind: 'person' as const, id: personId },
    { kind: 'actor' as const, id: actor.id },
  ];
  for (const action of ['share', 'manage'] as const) {
    // oxlint-disable-next-line no-await-in-loop -- two keys, asked in order under one lock
    const held = await checkAuthority(tx, subjects, {
      collection: 'access',
      action,
      scope: { kind: 'business', id: null },
    });
    if (!held.ok) throw new Refusal(NOT_AUTHORISED);
  }
  return actor.id;
}

/** Refused while the first-client gate is shut to an act that gives someone access. */
export async function gateOpen(tx: TenantQuery): Promise<void> {
  const shut = await effectsGate(tx, ADMITS);
  if (shut !== undefined)
    throw new Refusal(`the first-client gate is shut to giving access (${shut.names.join(', ')})`);
}

/**
 * The address's ownership rules, asked under its lock: no other business
 * holds it (`login_address_held_elsewhere`, on the runtime login), no
 * invitation here is pending for it, and no person here but `own` holds it
 * confirmed. Each refusal names the rule and never the address.
 */
export async function addressFree(
  run: Staffing,
  tx: TenantQuery,
  address: string,
  own: string | null,
): Promise<void> {
  const elsewhere = await run.runtime.withBusiness(
    run.businessId,
    async (check) => await heldElsewhere(check, address),
  );
  if (elsewhere)
    throw new Refusal(
      'LOGIN_HELD_ELSEWHERE: this address already has an Ops Astro account with another business',
    );
  const pending = await tx.query(
    `select 1 from public.invitations
      where business_id = $1 and address = lower(btrim($2)) and state = 'pending'
        and expires_at > clock_timestamp()`,
    [tx.businessId, address],
  );
  if (pending.length > 0)
    throw new Refusal('an invitation here is pending for this address: revoke it first');
  const held = await tx.query(
    `select 1 from public.person_identifiers
      where business_id = $1 and kind = 'email' and review_state = 'confirmed'
        and retired_at is null and lower(btrim(value)) = lower(btrim($2))
        and person_id is distinct from $3::uuid`,
    [tx.businessId, address, own],
  );
  if (held.length > 0)
    throw new Refusal('another person of this business already holds this address confirmed');
}

/** Refused when the subject is a login of any business, other than `own`. */
export async function subjectFree(
  tx: TenantQuery,
  subject: string,
  own: string | null,
): Promise<void> {
  const rows = await tx.query(
    `select 1 from public.logins
      where provider = 'supabase' and subject = $1 and id is distinct from $2::uuid`,
    [subject, own],
  );
  if (rows.length > 0) throw new Refusal("the provider's user is already a login of a business");
}

/**
 * The address confirmed on the person, with the operator's provenance: the
 * receipt that vouches for it is its source. As invitation acceptance writes
 * it, so password recovery (`password-reset-login.ts`) and the address rules
 * read it alike.
 */
export async function confirmAddress(
  tx: TenantQuery,
  personId: string,
  address: string,
  receiptId: string,
): Promise<void> {
  await tx.query(
    `insert into public.person_identifiers
       (business_id, id, person_id, kind, value, observed_value, source_system, source_id,
        review_state)
     values ($1, gen_random_uuid(), $2, 'email', lower(btrim($3)), $3, 'operator', $4, 'confirmed')
     on conflict (business_id, person_id, kind, value)
       do update set review_state = 'confirmed', last_observed_at = now()`,
    [tx.businessId, personId, address, receiptId],
  );
  // A retired identifier of the same value stays retired: nothing here brings one back.
  const live = await tx.query(
    `select 1 from public.person_identifiers
      where business_id = $1 and person_id = $2 and kind = 'email' and value = lower(btrim($3))
        and review_state = 'confirmed' and retired_at is null`,
    [tx.businessId, personId, address],
  );
  if (live.length === 0)
    throw new Refusal('the person holds this address as a retired identifier: refused');
}

/** One applied audit event for the act, by `actorId`, its payload fingerprinted. */
export async function audit(
  tx: TenantQuery,
  event: {
    readonly actorId: string;
    readonly command: string;
    readonly operationId: string;
    readonly subjectRecordId: string;
    readonly payload: Readonly<Record<string, unknown>>;
  },
): Promise<void> {
  await writeAuditEvent(tx, {
    actorId: event.actorId,
    command: event.command,
    operationId: event.operationId,
    outcome: 'applied',
    subjectRecordId: event.subjectRecordId,
    payloadDigest: payloadDigest(event.payload),
  });
}
