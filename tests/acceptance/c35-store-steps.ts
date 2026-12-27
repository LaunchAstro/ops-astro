// SPDX-License-Identifier: AGPL-3.0-only
//
// The review steps before the one a C35 recipe is about, taken through the records' own
// functions, the ones the commands call, as the application role in one transaction. The lease
// they stand on is never made here: its task, client, proposal, approval and pickup are the
// commands' (`c35-bodies.ts`), as is the step under test. Each step throws on a refusal.

import {
  CAPTURE_WIDTHS,
  DATABASE_STORAGE,
  REVIEW_COLLECTION,
  askCaptures,
  claimLockedCaptures,
  clientPinSource,
  decideChangeRequest,
  fileChangeRequest,
  lockClaimedCapture,
  lockRevisionCaptures,
  openPageReview,
  writeLandedCapture,
  type CaptureWidth,
  type Covering,
  type TenantQuery,
} from '../../packages/core-records/src/index.ts';

/** The grants a change request stands on, as its commands ask them (`review-change.ts`). */
const PROPOSAL_COLLECTION = 'proposal';

/** The admin, on their own grants. */
export interface Admin {
  readonly actorId: string;
  readonly personId: string;
}

/** Runs `work` for the admin in one transaction of their business. */
export type InReviewStore = <T>(work: (tx: TenantQuery, admin: Admin) => Promise<T>) => Promise<T>;

/** What an open names: `review.open`'s body. */
export interface ReviewedPage {
  readonly taskId: string;
  readonly pageUrl: string;
  readonly path: string;
  readonly sourceRevision: string;
}

/** A revision under a lease on its task: the body a claim, a land and a carry share. */
export interface LeasedRevision extends Readonly<Record<string, unknown>> {
  readonly leaseId: string;
  readonly fence: number;
  readonly revisionId: string;
}

function done<T extends object>(step: string, answer: T): Exclude<T, { readonly code: string }> {
  if ('code' in answer) throw new Error(`matrix: ${step} refused ${String(answer.code)}`);
  return answer as Exclude<T, { readonly code: string }>;
}

const onGrants = (admin: Admin, collection: string, action: string): Covering => ({
  subjects: [
    { kind: 'person', id: admin.personId },
    { kind: 'actor', id: admin.actorId },
  ],
  collection,
  action,
});

/** The page's next revision opened, and both its captures asked. */
export async function askedRevision(
  tx: TenantQuery,
  admin: Admin,
  page: ReviewedPage,
): Promise<string> {
  const writer = { ...admin, delegationId: null };
  const { revision } = done('open', await openPageReview(tx, { ...page, writer }));
  const covering = onGrants(admin, REVIEW_COLLECTION, 'write');
  done('capture', await askCaptures(tx, revision.id, covering, writer, 'wait'));
  return revision.id;
}

/** Both captures claimed under the lease. */
export async function claimBoth(
  tx: TenantQuery,
  taskId: string,
  at: LeasedRevision,
): Promise<void> {
  const lease = { taskId, leaseId: at.leaseId, fence: at.fence };
  const { ids } = done('capture lock', await lockRevisionCaptures(tx, at.revisionId, lease));
  done('capture_claim', await claimLockedCaptures(tx, ids, lease));
}

/** One claimed capture landed under the lease; its picture. */
export async function landOne(
  tx: TenantQuery,
  taskId: string,
  at: LeasedRevision,
  landing: {
    readonly width: CaptureWidth;
    readonly picture: string;
    readonly observation: Readonly<Record<string, unknown>>;
  },
): Promise<string> {
  const lease = { taskId, leaseId: at.leaseId, fence: at.fence };
  const named = { revisionId: at.revisionId, width: landing.width };
  const { captureId } = done('capture_land', await lockClaimedCapture(tx, named, lease));
  const stored = await DATABASE_STORAGE.put(tx, Buffer.from(landing.picture, 'base64'));
  if ('refused' in stored) throw new Error(`matrix: the picture refused ${stored.refused}`);
  await writeLandedCapture(tx, captureId, {
    observation: landing.observation,
    pictureId: stored.id,
    pictureDigest: stored.digest,
  });
  return stored.id;
}

/** The page's next revision asked, claimed and landed at every width under the lease. */
export async function landedRevision(
  tx: TenantQuery,
  admin: Admin,
  page: ReviewedPage,
  lease: { readonly leaseId: string; readonly fence: number },
  landing: Omit<Parameters<typeof landOne>[3], 'width'>,
): Promise<LeasedRevision> {
  const at = { ...lease, revisionId: await askedRevision(tx, admin, page) };
  await claimBoth(tx, page.taskId, at);
  for (const width of CAPTURE_WIDTHS) {
    // The two widths land one after the other under the lease.
    // eslint-disable-next-line no-await-in-loop
    await landOne(tx, page.taskId, at, { ...landing, width });
  }
  return at;
}

/** The client pin filed as a change request and approved; the request. */
export async function approvedChange(
  tx: TenantQuery,
  admin: Admin,
  commentId: string,
): Promise<string> {
  const source = await clientPinSource(tx, commentId);
  if (source === undefined) throw new Error(`matrix: no client pin ${commentId}`);
  const filed = done(
    'propose_change',
    await fileChangeRequest(
      tx,
      source,
      'a change asked for',
      onGrants(admin, PROPOSAL_COLLECTION, 'write'),
      admin,
    ),
  );
  const covering = onGrants(admin, PROPOSAL_COLLECTION, 'decide');
  done('decide_change', await decideChangeRequest(tx, filed.id, 'approve', covering, admin));
  return filed.id;
}
