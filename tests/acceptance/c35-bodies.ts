// SPDX-License-Identifier: AGPL-3.0-only
/* eslint-disable max-lines -- every C35 command's body, person and agent, read in one place */
//
// C35's and C57's positive bodies for the role-case matrix (#2011, #2016, #2117), answered from `role-case-setup.ts`'s
// `tableBody`: a review is opened by the admin on a task under a client of its own, for that
// client's bound about page, so the capture and the read each name one the admin reaches.

import { randomUUID } from 'node:crypto';
import type { CommandName } from '../../packages/core-wire/src/surface.ts';
import { ABOUT_FILE } from '../site/party-site-fixture.ts';
import { madeClient } from './role-case-access-bodies.ts';
import type { BodyContext, Prepared } from './role-case-bodies.ts';
import type { AdminConnection } from '../../packages/core-records/src/tenancy/database.ts';
import type { Caller } from './cast.ts';
import type { Answer } from './world.ts';
import { PROPOSAL } from './role-case-bodies.ts';
import {
  approvedChange,
  askedRevision,
  claimBoth,
  landOne,
  landedRevision,
  type InReviewStore,
  type ReviewedPage,
} from './c35-store-steps.ts';
import { decisionBody } from './c35-x-seeds.ts';

export const C35_NAMES: ReadonlySet<string> = new Set([
  'review.open',
  'review.capture',
  'review.pin_comment',
  'review.read',
  'review.capture_claim',
  'review.capture_land',
  'review.carry_pins',
  'review.picture',
  'review.propose_change',
  'review.decide_change',
  'review.make_change_task',
  'review.decide',
  'review.record_astra_review',
  'review.record_run_review',
]);

/**
 * A page to review: a fresh task under a client of the admin's, that client's bound page, and the
 * revision the task is at. Undefined where the harness binds no client site.
 */
async function pageToReview(
  context: BodyContext,
): Promise<{ readonly page: ReviewedPage; readonly taskRevision: unknown } | undefined> {
  if (context.bindClientSite === undefined) return undefined;
  const task = await context.freshTask('a task a page review is opened on');
  const partyId = await madeClient(context);
  const set = await context.asPerson('task.set_party', {
    recordId: task.id,
    expectedRevision: task.revision,
    fields: { client: partyId },
  });
  if (set.code !== 'ok') throw new Error(`matrix: task.set_party refused ${set.code}`);
  const pageUrl = await context.bindClientSite(partyId);
  return {
    page: { taskId: task.id, pageUrl, path: ABOUT_FILE, sourceRevision: `rev-${randomUUID()}` },
    taskRevision: set.body['revision'],
  };
}

const NO_SITE = { exception: 'this harness binds no client site (C35)' } as const;

/** An open's body: a page to review. */
async function openBody(context: BodyContext): Promise<Prepared> {
  const made = await pageToReview(context);
  return made === undefined ? NO_SITE : { body: { ...made.page } };
}

/** A pin on a spot of an asked revision's desktop capture. */
const pinOn = (revisionId: unknown, xywh: string, body: string): Fields => ({
  revisionId,
  width: 1480,
  selector: [
    {
      type: 'FragmentSelector',
      conformsTo: 'http://www.w3.org/TR/media-frags/',
      value: `xywh=${xywh}`,
    },
  ],
  body,
  audience: 'internal',
});

/** A pin's body (#2012): the revision's captures asked first, then a spot on the desktop one. */
async function pinBody(context: BodyContext, revisionId: unknown): Promise<Prepared> {
  detailOf(await context.asPerson('review.capture', { revisionId }), 'review.capture');
  return { body: { ...pinOn(revisionId, '0,0,9,9', 'a pin') } };
}

/** The pin sent, then rewritten as a client's, as client review is off; its comment. */
async function clientPin(context: BodyContext, pin: Fields): Promise<string> {
  if (context.asClientPin === undefined) throw new Error('matrix: no client pin seeder');
  const pinned = detailOf(await context.asPerson('review.pin_comment', pin), 'review.pin_comment');
  const commentId = String(pinned['commentId']);
  await context.asClientPin(commentId);
  return commentId;
}

/**
 * C57's bodies (#2016): a client pin on the revision, filed as a change request for a decision.
 */
async function changeBody(
  context: BodyContext,
  name: CommandName,
  revisionId: unknown,
): Promise<Prepared> {
  const pin = await pinBody(context, revisionId);
  if (!('body' in pin)) return pin;
  const filing = { commentId: await clientPin(context, pin.body), text: 'a change asked for' };
  if (name === 'review.propose_change') return { body: filing };
  const filed = detailOf(
    await context.asPerson('review.propose_change', filing),
    'review.propose_change',
  );
  return { body: { changeRequestId: filed['changeRequestId'], decision: 'approve' } };
}

export async function c35PositiveBody(name: CommandName, context: BodyContext): Promise<Prepared> {
  if (name === 'review.record_run_review')
    return {
      exception:
        'agent-only independent review run; exercised in tests/review/an-independent-agent-run-unlocks-only-its-reviewed-revision.test.ts',
    };
  if (WORKER_NAMES.has(name)) return await workerBody(name, context);
  const open = await openBody(context);
  if (name === 'review.open' || !('body' in open)) return open;
  const opened = await context.asPerson('review.open', open.body);
  if (opened.code !== 'ok') throw new Error(`matrix: review.open refused ${opened.code}`);
  const detail = opened.body['detail'] as Readonly<Record<string, unknown>>;
  if (name === 'review.pin_comment') return await pinBody(context, detail['revisionId']);
  if (name === 'review.propose_change' || name === 'review.decide_change') {
    return await changeBody(context, name, detail['revisionId']);
  }
  if (name === 'review.decide' || name === 'review.record_astra_review') {
    return await decisionBody(name, context, open.body, detail);
  }
  return name === 'review.capture'
    ? { body: { revisionId: detail['revisionId'] } }
    : { body: { reviewId: detail['reviewId'] } };
}

/**
 * A review of another business's with a revision, written as its open writes it, for the
 * identifier cases. A media review names no page, so no site of that business is needed. A
 * task holds one media review (`reviews_one_media_per_task`, #2126), so a second seed on the
 * same task opens the next revision of that review, as a second open does.
 */
export async function seedForeignReview(
  admin: Pick<AdminConnection, 'execute'>,
  business: string,
  taskId: string,
  by: Pick<Caller, 'actorId' | 'personId'>,
): Promise<{ readonly reviewId: string; readonly revisionId: string }> {
  const revisionId = randomUUID();
  await admin.execute(
    `insert into public.reviews
       (business_id, id, task_id, kind, opened_by_actor_id, opened_by_person_id)
     values ($1, $2, $3, 'media', $4, $5)
     on conflict (business_id, task_id) where kind = 'media' do nothing`,
    [business, randomUUID(), taskId, by.actorId, by.personId],
  );
  const [review] = await admin.execute<{ readonly id: string }>(
    `select id from public.reviews where business_id = $1 and task_id = $2 and kind = 'media'`,
    [business, taskId],
  );
  if (review === undefined) throw new Error('seedForeignReview: no media review on the task');
  await admin.execute(
    `insert into public.review_revisions
       (business_id, id, review_id, number, digest, created_by_actor_id, created_by_person_id)
     select $1, $2, $3, coalesce(max(number), 0) + 1, 'sha256:0', $4, $5
       from public.review_revisions where business_id = $1 and review_id = $3`,
    [business, revisionId, review.id, by.actorId, by.personId],
  );
  return { reviewId: review.id, revisionId };
}

/**
 * What a lease on the review's task lets its holder do: the claim, the land, the carry and an
 * approved change request's task (#2117). And the picture read a land leaves behind.
 */
const WORKER_NAMES: ReadonlySet<string> = new Set([
  'review.capture_claim',
  'review.capture_land',
  'review.carry_pins',
  'review.make_change_task',
  'review.picture',
]);

/** What a land carries at one width: the picture's bytes, base64, and the page observation. */
export const LANDING: {
  readonly width: 1480;
  readonly picture: string;
  readonly observation: Readonly<Record<string, unknown>>;
} = {
  width: 1480,
  picture: Buffer.from('a page capture').toString('base64'),
  observation: {
    url: 'https://agency.example/about/',
    status: 200,
    documentDigest: 'sha256:0',
    text: 'About',
    html: '<h1>About</h1>',
    stylesheets: {},
  },
};

type Fields = Readonly<Record<string, unknown>>;

const detailOf = (answer: Answer, what: string): Fields => {
  if (answer.code !== 'ok') throw new Error(`matrix: ${what} refused ${answer.code}`);
  return answer.body['detail'] as Fields;
};

/**
 * The admin's own lease on `page`'s task, every step of it through the commands: what a person
 * working their own pickup claims and lands under. The proposal locks the client, so the client
 * is set and its page bound first (P26 low 4).
 */
async function ownLease(
  context: BodyContext,
  page: ReviewedPage,
  taskRevision: unknown,
): Promise<{ readonly leaseId: string; readonly fence: number }> {
  const proposed = detailOf(
    await context.asPerson('task.propose', {
      recordId: page.taskId,
      expectedRevision: taskRevision,
      ...PROPOSAL,
    }),
    'task.propose',
  );
  const decided = detailOf(
    await context.asPerson('task.decide', {
      gateId: proposed['gateId'],
      versionId: proposed['versionId'],
      decision: 'approve',
      note: 'approved so its review is worked',
    }),
    'task.decide',
  );
  const picked = detailOf(
    await context.asPerson('task.pickup', { reservationId: decided['reservationId'] }),
    'task.pickup',
  );
  return { leaseId: String(picked['leaseId']), fence: Number(picked['fence']) };
}

/** What a worker's recipe stands on: the page, the lease on its task, and the records' steps. */
interface Work {
  readonly page: ReviewedPage;
  readonly lease: { readonly leaseId: string; readonly fence: number };
  readonly inStore: InReviewStore;
}

/**
 * A carry with a pin to carry: the first revision landed and pinned, the next one opened and
 * landed; the body carries onto the next.
 */
async function carryBody(context: BodyContext, work: Work): Promise<Prepared> {
  const { page, lease, inStore } = work;
  const first = await inStore((tx, admin) => landedRevision(tx, admin, page, lease, LANDING));
  const pin = pinOn(first.revisionId, '0,0,40,40', 'a pin the carry takes onward');
  detailOf(await context.asPerson('review.pin_comment', pin), 'review.pin_comment');
  const next = { ...page, sourceRevision: `${page.sourceRevision}-next` };
  return {
    body: await inStore((tx, admin) => landedRevision(tx, admin, next, lease, LANDING)),
  };
}

/** An approved change request on the leased task (#2117): the body makes it a task. */
async function changeTaskBody(context: BodyContext, work: Work): Promise<Prepared> {
  const { page, lease, inStore } = work;
  const revisionId = await inStore((tx, admin) => askedRevision(tx, admin, page));
  const commentId = await clientPin(context, pinOn(revisionId, '0,0,9,9', 'a pin'));
  const changeRequestId = await inStore((tx, admin) => approvedChange(tx, admin, commentId));
  return { body: { ...lease, changeRequestId } };
}

/**
 * The claim under the admin's own lease, a land of what it claimed, the carry of a pin onto a
 * landed next revision, a change request's task, and the landed picture. The review's steps
 * before the one under test are the records' (`c35-store-steps.ts`).
 */
async function workerBody(name: CommandName, context: BodyContext): Promise<Prepared> {
  const made = await pageToReview(context);
  if (made === undefined || context.inReviewStore === undefined) return NO_SITE;
  const { page } = made;
  const lease = await ownLease(context, page, made.taskRevision);
  const work = { page, lease, inStore: context.inReviewStore };
  if (name === 'review.carry_pins') return await carryBody(context, work);
  if (name === 'review.make_change_task') return await changeTaskBody(context, work);
  return await work.inStore(async (tx, admin) => {
    const at = { ...lease, revisionId: await askedRevision(tx, admin, page) };
    if (name === 'review.capture_claim') return { body: at };
    await claimBoth(tx, page.taskId, at);
    if (name === 'review.capture_land') return { body: { ...at, ...LANDING } };
    return { body: { pictureId: await landOne(tx, page.taskId, at, LANDING) } };
  });
}

/** A media review on `taskId` with both widths asked, as the ask writes them; its revision. */
export async function seedAskedRevision(
  admin: Pick<AdminConnection, 'execute'>,
  business: string,
  taskId: string,
  by: Pick<Caller, 'actorId' | 'personId'>,
): Promise<string> {
  const { revisionId } = await seedForeignReview(admin, business, taskId, by);
  await admin.execute(
    `insert into public.review_captures
       (business_id, id, revision_id, width, asked_by_actor_id, asked_by_person_id)
     select $1, gen_random_uuid(), $2, w.width, $3, $4 from unnest($5::int[]) as w (width)`,
    [business, revisionId, by.actorId, by.personId, [1480, 390]],
  );
  return revisionId;
}

/**
 * A picture of another business's, landed on a capture of `revisionId` under `lease`, as a land
 * writes it, for the identifier cases: the stored object and the capture row that names it.
 */
export async function seedForeignPicture(
  admin: Pick<AdminConnection, 'execute'>,
  business: string,
  revisionId: string,
  lease: { readonly leaseId: string; readonly fence: number },
  by: Pick<Caller, 'actorId' | 'personId'>,
): Promise<string> {
  const pictureId = randomUUID();
  await admin.execute(
    `insert into public.storage_objects (business_id, id, digest, byte_count, body)
     values ($1, $2, 'sha256:0', 4, 'seed'::bytea)`,
    [business, pictureId],
  );
  await admin.execute(
    `insert into public.review_captures
       (business_id, id, revision_id, width, state, asked_by_actor_id, asked_by_person_id,
        lease_id, fence, observation, picture_id, picture_digest, landed_at)
     values ($1, gen_random_uuid(), $2, 1480, 'landed', $3, $4, $5, $6, '{}'::jsonb, $7,
             'sha256:0', now())`,
    [business, revisionId, by.actorId, by.personId, lease.leaseId, lease.fence, pictureId],
  );
  return pictureId;
}

/** What D06's agent cells ask of their harness: the owner's connection and the agent prefix. */
interface AgentWorker {
  readonly world: {
    readonly db: { readonly admin: Pick<AdminConnection, 'execute'> };
    readonly alpha: string;
    readonly ada: Pick<Caller, 'actorId' | 'personId'>;
  };
  asAgent(name: CommandName, body: Fields, credential?: string): Promise<Answer>;
}

/**
 * D06's positive agent body for the claim and the land: a revision asked on the held lease's task,
 * owner-seeded, claimed first by the agent for a land. Undefined for every other operation.
 */
export async function c35AgentBody(
  harness: AgentWorker,
  name: CommandName,
  held: { readonly taskId: string; readonly leaseId: string; readonly fence: number },
  credential: string,
): Promise<Fields | undefined> {
  const worker = ['review.capture_claim', 'review.capture_land', 'review.carry_pins'];
  if (!worker.includes(name)) return undefined;
  const { world } = harness;
  const revisionId = await seedAskedRevision(world.db.admin, world.alpha, held.taskId, world.ada);
  const lease = { leaseId: held.leaseId, fence: held.fence, revisionId };
  if (name === 'review.capture_claim') return lease;
  detailOf(await harness.asAgent('review.capture_claim', lease, credential), 'agent claim');
  if (name === 'review.capture_land') return { ...lease, ...LANDING };
  for (const width of [1480, 390]) {
    // The two widths land one after the other under the lease.
    // eslint-disable-next-line no-await-in-loop
    const landed = await harness.asAgent(
      'review.capture_land',
      { ...lease, ...LANDING, width },
      credential,
    );
    detailOf(landed, 'agent land');
  }
  return lease;
}
