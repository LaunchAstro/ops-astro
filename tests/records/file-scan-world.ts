// SPDX-License-Identifier: AGPL-3.0-only
//
// One database for the file scan proofs (20261226030000): two businesses with a
// client and an uploader each. The application, the mail worker and the scanner
// connect by logins of their own, so `current_user` is that login's name and not
// its group's. References reach each state by the way the product takes.

import { randomBytes, randomUUID } from 'node:crypto';
import {
  connect,
  connectAsAdmin,
  type AdminConnection,
  type Database,
  type TenantQuery,
} from '../../packages/core-records/src/tenancy/database.ts';
import { insertActor, insertBusiness, insertPerson } from '../identity/fixture.ts';
import { landScan, missScan, type Refusal } from '../support/file-scans.ts';
import { createFreshDatabase, type FreshDatabase } from '../support/fresh-database.ts';

export const BYTES = 42;
export const DIGEST: string = `sha256:${'a'.repeat(64)}`;

export interface Tenant {
  readonly business: string;
  readonly client: string;
  readonly person: string;
  readonly actor: string;
}

export interface ScanWorld {
  readonly db: FreshDatabase;
  readonly alpha: Tenant;
  readonly bravo: Tenant;
  /** The mail worker's own login, a member of its group alone. */
  readonly mail: Database;
  /** The scanner's own login, a member of its group alone. */
  readonly scanner: AdminConnection;
  readonly scannerLogin: string;
  readonly mailLogin: string;
  close(): Promise<void>;
}

async function tenant(db: Database, key: string): Promise<Tenant> {
  const business = await insertBusiness(db, key);
  return await db.withBusiness(business, async (tx) => {
    const person = await insertPerson(tx, `${key} uploader`);
    const actor = await insertActor(tx, person);
    const client = randomUUID();
    await tx.query(
      `insert into public.clients (business_id, id, name, created_by_actor_id)
       values ($1, $2, $3, $4)`,
      [business, client, `${key} client`, actor],
    );
    return { business, client, person, actor };
  });
}

/** A login that belongs to one group and holds nothing of its own. */
async function login(
  admin: AdminConnection,
  name: string,
  group: 'ops_astro_mail' | 'ops_astro_scanner',
): Promise<string> {
  const password = randomBytes(24).toString('base64url');
  await admin.execute(
    `create role "${name}" login password '${password}' nosuperuser nocreatedb nocreaterole ` +
      `nobypassrls inherit in role ${group}`,
  );
  return password;
}

export async function openScanWorld(part: string): Promise<ScanWorld> {
  const db = await createFreshDatabase({ part });
  const mailLogin = `${db.name}_mail`;
  const scannerLogin = `${db.name}_scan`;
  const urlOf = (user: string, password: string): string => {
    const url = new URL(db.appUrl);
    url.username = user;
    url.password = password;
    return url.toString();
  };
  const mail = connect(urlOf(mailLogin, await login(db.admin, mailLogin, 'ops_astro_mail')));
  const scanner = connectAsAdmin(
    urlOf(scannerLogin, await login(db.admin, scannerLogin, 'ops_astro_scanner')),
    { source: 'restricted', max: 1 },
  );
  return {
    db,
    alpha: await tenant(db.app, 'alpha'),
    bravo: await tenant(db.app, 'bravo'),
    mail,
    scanner,
    scannerLogin,
    mailLogin,
    close: async () => {
      await mail.close();
      await scanner.close();
      await db.admin.execute(`drop role "${mailLogin}", "${scannerLogin}"`);
      await db.drop();
    },
  };
}

/** A started reference, as the application makes one: no upload yet, or one named. */
export async function pendingReference(
  world: ScanWorld,
  of: Tenant = world.alpha,
  upload = true,
): Promise<string> {
  return await world.db.app.withBusiness(of.business, async (tx) => {
    const id = randomUUID();
    const object = randomUUID();
    await tx.query(
      `insert into public.client_references
         (business_id, id, client_id, uploaded_by_person_id, uploaded_by_actor_id, original_name,
          declared_type, declared_bytes, declared_digest, object_id, object_key, part_bytes)
       values ($1, $2, $3, $4, $5, 'made-up.pdf', 'application/pdf', $6, $7, $8, $9, 64)`,
      [
        of.business,
        id,
        of.client,
        of.person,
        of.actor,
        BYTES,
        DIGEST,
        object,
        [of.business, of.client, id, object].join('/'),
      ],
    );
    if (upload)
      await tx.query(
        'update public.client_references set upload_id = $3 where business_id = $1 and id = $2',
        [of.business, id, `upload-${id}`],
      );
    return id;
  });
}

/** A whole reference whose scan is due. */
export async function waitingReference(world: ScanWorld, at?: Tenant): Promise<string> {
  const of = at ?? world.alpha;
  const id = await pendingReference(world, of);
  await world.db.app.withBusiness(of.business, (tx) =>
    tx.query(
      `update public.client_references set status = 'waiting' where business_id = $1 and id = $2`,
      [of.business, id],
    ),
  );
  return id;
}

/** The removal's first step, as the application takes it. */
export const removing = async (tx: TenantQuery, id: string): Promise<unknown> =>
  await tx.query(
    `update public.client_references
        set status = 'removing', refusal = null, scan_engine = null, scanned_at = null
      where business_id = $1 and id = $2`,
    [tx.businessId, id],
  );

export const STATES = [
  'pending, no upload',
  'pending',
  'waiting',
  'ready',
  'refused: virus',
  'refused: unreadable',
  'refused: mismatch',
  'refused: missing',
  'removing',
] as const;
export type State = (typeof STATES)[number];

/** A reference in a state, brought there by the way the product takes. */
export async function referenceIn(
  world: ScanWorld,
  state: State,
  of: Tenant = world.alpha,
): Promise<string> {
  if (state === 'pending, no upload') return await pendingReference(world, of, false);
  if (state === 'pending') return await pendingReference(world, of);
  const id = await waitingReference(world, of);
  if (state === 'ready') await landScan(world.db.admin, of.business, id);
  else if (state === 'refused: missing') await missScan(world.db.admin, of.business, id);
  else if (state.startsWith('refused: '))
    await landScan(world.db.admin, of.business, id, state.slice(9) as Refusal);
  else if (state === 'removing')
    await world.db.app.withBusiness(of.business, (tx) => removing(tx, id));
  return id;
}

export interface StoredReference {
  readonly status: string;
  readonly refusal: string | null;
  readonly scan_engine: string | null;
  readonly scanned_at: Date | null;
  readonly upload_id: string | null;
}

/** The reference and its scans as the owner reads them. */
export async function stored(
  world: ScanWorld,
  id: string,
): Promise<{
  readonly reference: StoredReference | undefined;
  readonly scans: readonly Record<string, unknown>[];
}> {
  const [reference] = await world.db.admin.execute<StoredReference>(
    `select status, refusal, scan_engine, scanned_at, upload_id
       from public.client_references where id = $1`,
    [id],
  );
  const scans = await world.db.admin.execute<Record<string, unknown>>(
    'select * from public.file_scans where reference_id = $1',
    [id],
  );
  return { reference, scans };
}

/** The scan's functions as the scanner calls them, on its own login. */
export const scannerCalls = (
  world: ScanWorld,
): {
  claim(business: string): Promise<Record<string, unknown> | undefined>;
  land(call: Landing): Promise<boolean | null | undefined>;
  defer(business: string, scan: string, claim: string, reason: string | null): Promise<unknown>;
} => ({
  claim: async (business) =>
    (
      await world.scanner.execute<Record<string, unknown>>(
        'select * from ops.claim_file_scan($1)',
        [business],
      )
    )[0],
  land: async (call) =>
    (
      await world.scanner.execute<{ landed: boolean | null }>(
        `select ops.land_file_scan($1, $2, $3, $4, $5, $6, $7, $8, $9,
           clock_timestamp() - make_interval(hours => $10)) as landed`,
        [
          call.business,
          call.scan,
          call.claim,
          call.verdict ?? 'clean',
          call.reason ?? null,
          call.bytes === undefined ? BYTES : call.bytes,
          call.digest === undefined ? DIGEST : call.digest,
          call.tag === undefined ? 'seen' : call.tag,
          call.engine === undefined ? 'made-up engine' : call.engine,
          call.signaturesHours ?? 1,
        ],
      )
    )[0]?.landed,
  defer: async (business, scan, claim, reason) =>
    (
      await world.scanner.execute<{ deferred: unknown }>(
        'select ops.defer_file_scan($1, $2, $3, $4) as deferred',
        [business, scan, claim, reason],
      )
    )[0]?.deferred,
});

/** Nothing left waiting so far is due again, so the next case claims its own scan. */
export async function setScansAside(world: ScanWorld | undefined): Promise<void> {
  await world?.db.admin.execute(
    `update public.file_scans set next_at = 'infinity' where state in ('waiting', 'claimed')`,
  );
}

/** This reference's scan is due now: its wait, or its claim's ten minutes, are over. */
export async function dueNow(world: ScanWorld, id: string): Promise<void> {
  await world.db.admin.execute(
    'update public.file_scans set next_at = clock_timestamp() where reference_id = $1',
    [id],
  );
}

/** A waiting reference of alpha's and the live claim on its scan. */
export async function claimedReference(
  world: ScanWorld,
): Promise<Landing & { readonly id: string }> {
  const id = await waitingReference(world);
  const { business } = world.alpha;
  const row = await scannerCalls(world).claim(business);
  return { id, business, scan: String(row?.['scan']), claim: String(row?.['claim']) };
}

export interface Landing {
  readonly business: string;
  readonly scan: string;
  readonly claim: string;
  readonly verdict?: string;
  readonly reason?: string;
  readonly bytes?: number | null;
  readonly digest?: string | null;
  readonly tag?: string | null;
  readonly engine?: string | null;
  /** How old the signatures are, in whole hours; under zero is in the future. */
  readonly signaturesHours?: number;
}
