// SPDX-License-Identifier: AGPL-3.0-only
//
// The positive control's recipes for S0-5's gate commands, split from
// `role-case-positive-body.ts` to keep it under the per-file cap. An item is
// recorded once per installation, so the recipe cycles through them all and,
// where the harness can, has the owner clear the item first so its record
// applies. The mode change needs every item done, so it records them all
// once, and again after any clear.

import { randomUUID } from 'node:crypto';
import { GATE_ITEMS } from '../../packages/core-commands/src/index.ts';
import { CAPTURE_POOL_VERSION } from '../../packages/core-connectors/src/index.ts';
import {
  liveFactor,
  recordFactorEnrolled,
  recordFactorVerified,
  type Database,
} from '../../packages/core-records/src/index.ts';
import type { Caller } from './cast.ts';
import type { BodyContext, Prepared } from './role-case-bodies.ts';

type GateCommand =
  | 'operations.record_gate_item'
  | 'operations.change_installation_mode'
  | 'operations.record_capture_pool_review';

const evidence = (item: string): string => `https://evidence.example/${item}/${randomUUID()}`;

/** The operations page, where the last tested restore is shown: `tested-backups`' one link. */
export const OPERATIONS_PAGE_LINK = 'https://evidence.example/settings/operations/';

/** Made-up owner's lines for the two closing lines (S0-5); the eight items carry none. */
export const OWNER_LINES: Readonly<Record<string, string>> = {
  'cloudflare-rolled': "The new credential is in the vault item's password field only.",
  'training-line': 'Model training switched off on both model accounts, 2026-09-28.',
};

/**
 * The evidence link for a published legal version (C81): the public page for
 * the three public documents, the operations view for the breach runbook,
 * each pinned to the version and its digest.
 */
export function versionLink(
  key: string,
  document: string,
  version: string,
  digest: string,
): string {
  const pin = `digest=${digest}`;
  return document === 'breach-runbook'
    ? `https://evidence.example/settings/operations/?runbook=${version}&${pin}`
    : `https://evidence.example/legal/${key}/${document}/?version=${version}&${pin}`;
}

/** Items 3 to 6 and the document whose published version each links (C81). */
const LEGAL_EVIDENCE: Readonly<Record<string, string>> = {
  'legal-basics': 'privacy-policy',
  'privacy-act-statement': 'data-handling',
  'overseas-register': 'privacy-policy',
  'breach-runbook': 'breach-runbook',
};

/** The owner's connection, which passes row security. */
interface Owner {
  execute<Row>(text: string, parameters?: readonly unknown[]): Promise<readonly Row[]>;
}

// A made-up published version of each document the business has none of,
// written as the owner's connection would, past the commands.
const SEED = `insert into public.legal_document_versions
    (business_id, id, document, version, body, body_digest, drafted_by_actor, approved_at,
     approved_by_actor, approved_digest, published_at, published_by_actor, register,
     register_digest, data_classes, data_classes_digest)
  select a.business_id, gen_random_uuid(), d.document, '0.0', d.body, '', a.id, now(), a.id,
         encode(sha256(convert_to(d.body, 'UTF8')), 'hex'), now(), a.id,
         p.listed, p.digest, p.listed, p.digest
    from (select business_id, id from public.actors where business_id = $1 order by id limit 1) a
   cross join (values ('privacy-policy', 'A made-up policy.'), ('data-handling', 'A made-up statement.'),
     ('breach-runbook', 'A made-up runbook.')) d (document, body)
   cross join lateral (select case when d.document = 'privacy-policy' then '[]'::jsonb end,
                              case when d.document = 'privacy-policy' then 'made-up' end)
                    p (listed, digest)
   where not exists (select 1 from public.legal_document_versions v
                      where v.business_id = $1 and v.document = d.document
                        and v.published_at is not null)
  on conflict do nothing`;

/**
 * Items 3 to 6's evidence in the business: the link to each document's
 * published version, publishing a made-up one where it has none. Read fresh
 * each time, since a later publish moves the version a link must name.
 */
export async function legalEvidence(
  owner: Owner,
  businessId: string,
): Promise<Readonly<Record<string, string>>> {
  await owner.execute(SEED, [businessId]);
  const rows = await owner.execute<{
    key: string;
    document: string;
    version: string;
    digest: string;
  }>(
    `select distinct on (v.document) b.key, v.document, v.version, v.body_digest as digest
       from public.legal_document_versions v
       join public.businesses b on b.id = v.business_id
      where v.business_id = $1 and v.published_at is not null
      order by v.document, v.published_at desc, v.drafted_at desc`,
    [businessId],
  );
  const link = new Map(
    rows.map((r) => [r.document, versionLink(r.key, r.document, r.version, r.digest)]),
  );
  return Object.fromEntries(
    Object.entries(LEGAL_EVIDENCE).map(([item, document]) => [item, link.get(document) ?? '']),
  );
}

/** A world's two connections: the owner's, and the application's, which row security holds. */
interface Connections {
  readonly admin: Owner;
  readonly app: Database;
}

/**
 * The recorder's own login given a verified factor, written as their enrolment
 * and code step write it, unless it has one: the evidence is readied many
 * times in one world, and a login has one live factor.
 */
async function verifiedFactor(app: Database, businessId: string, recorder: Caller): Promise<void> {
  const { personId, subject } = recorder;
  if (personId === null) throw new Error(`gate evidence: ${recorder.name} is no person here`);
  await app.withBusiness(businessId, async (tx) => {
    const factor =
      (await liveFactor(tx, personId, subject, { lock: true })) ??
      (await recordFactorEnrolled(tx, {
        personId,
        subject,
        provider: 'supabase',
        providerFactorId: randomUUID(),
      }));
    await recordFactorVerified(tx, { personId, factorId: factor.id, subject });
  });
}

/**
 * Every item's evidence for records by `recorder`, a person of `businessId`:
 * a restore drill stamped as passed just now (0070), which `tested-backups`
 * needs; a verified factor of the recorder's own login, which `second-factor`
 * needs (the cast signs its admin in with the second factor and writes no
 * factor row); and items 3 to 6's links (`legalEvidence`).
 */
export async function gateEvidence(
  db: Connections,
  businessId: string,
  recorder: Caller,
): Promise<Readonly<Record<string, string>>> {
  await db.admin.execute('select ops.record_tested_restore()');
  await verifiedFactor(db.app, businessId, recorder);
  return await legalEvidence(db.admin, businessId);
}

/**
 * The owner's hooks for the gate recipes, sent by `recorder`: clear an item's
 * record, ready every item's evidence (`gateEvidence`).
 */
export const gateContext = (
  db: Connections,
  businessId: string,
  recorder: Caller,
): Required<Pick<BodyContext, 'clearGateItem' | 'legalEvidence' | 'madeUpInstallation'>> => ({
  clearGateItem: async (item) => {
    await db.admin.execute('delete from ops.gate_items where item = $1', [item]);
  },
  // The one-way trigger guards the product's path; the fixture steps round it
  // for its own transaction only, as the restricted-call suites do.
  madeUpInstallation: async () => {
    await db.admin.execute(
      `with replica as (select set_config('session_replication_role', 'replica', true))
       update ops.installation set mode = 'made-up' from replica where mode = 'real'`,
    );
  },
  legalEvidence: async () => await gateEvidence(db, businessId, recorder),
});

/**
 * A record that closes this item or line, with made-up evidence; items 3 to 6
 * take theirs from `links` (`legalEvidence`) where the command checks it, and
 * `tested-backups` the operations page.
 */
export function gateRecordBody(
  item: string,
  links: Readonly<Record<string, string>> = {},
): Record<string, string> {
  const statement = OWNER_LINES[item];
  if (item === 'tested-backups') return { item, evidence: OPERATIONS_PAGE_LINK };
  if (statement === undefined) return { item, evidence: links[item] ?? evidence(item) };
  return { item, evidence: evidence(item), statement };
}

export function createGateBody(context: BodyContext): (name: GateCommand) => Promise<Prepared> {
  let sent = 0;
  let allDone = false;
  return async function gateBody(name: GateCommand): Promise<Prepared> {
    // C35 (#2018): a capture pool review is recorded under the same grant.
    if (name === 'operations.record_capture_pool_review') return { body: poolReviewBody() };
    if (name === 'operations.record_gate_item') {
      const item = GATE_ITEMS[sent % GATE_ITEMS.length]!;
      sent += 1;
      if (context.clearGateItem !== undefined) {
        await context.clearGateItem(item);
        allDone = false;
      }
      return { body: gateRecordBody(item, await context.legalEvidence?.()) };
    }
    await context.madeUpInstallation?.();
    if (allDone) return { body: { mode: 'real' } };
    const links = await context.legalEvidence?.();
    for (const item of GATE_ITEMS) {
      // oxlint-disable-next-line no-await-in-loop
      const answer = await context.asPerson(
        'operations.record_gate_item',
        gateRecordBody(item, links),
      );
      if (answer.code !== 'ok' && answer.code !== 'GATE_ITEM_ALREADY_RECORDED') {
        return { exception: `the gate item ${item} was refused ${String(answer.code)}` };
      }
    }
    allDone = true;
    return { body: { mode: 'real' } };
  };
}

/** C35 (#2018): a closed review of the capture pool, under an identity of its own each time. */
export function poolReviewBody(): Record<string, string> {
  const review = `pool-${randomUUID().slice(0, 8)}`;
  return {
    review,
    poolVersion: CAPTURE_POOL_VERSION,
    evidence: `https://evidence.example/pool/${review}`,
    company: 'Other Company Pty Ltd',
  };
}
