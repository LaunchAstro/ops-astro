// SPDX-License-Identifier: AGPL-3.0-only
//
// The site runner's review captures (#2013, C35; `docs/local/SITE-RUNNER.md`, "Review
// captures"): a person's approved `review_capture` step, picked up off the queue as the
// runner's agent actor like a correction's, with a lease of its own. Under that lease it
// claims the review's captures (`review.capture_claim`), takes the page observation once and
// a picture at each width the claim handed out, all through the C18-1 fence, renews the lease
// and lands each width (`review.capture_land`). The API judges the lease, the fence and the
// rows under lock at every call; finding the review grants nothing. A claim hands out only
// the widths not yet landed, so a retry never overwrites one. When a land answers `carryDue`,
// the runner carries the review's pins onto that revision under the same lease
// (`review-carry.ts`, #2166). A pickup that finds no width left to land carries instead when
// the task's newest revision still has a carry due, as after a carry refused once every width
// had landed; the API judges that carry as any other.
//
// The fence's pool is read after the claim (#2018): the agency's own pages from the settings,
// and for a review of a client's page, that page while the client's site binds it and the
// installation's closed reviews of the pool the fence runs now. Nothing is kept between captures.
//
// Spare work: the host runs it after the corrections, one capture a pass. A queue it cannot
// read fails the pass (`QueueUnread`), as the corrections' does, and so does a claim refused or
// never answered (`CaptureUnclaimed`), and so does a carry refused or never answered
// (`PinsUncarried`) or a pool it could not read (`PoolUnread`). A capture the fence or the
// browser refused lands nothing and hands the lease back failed with the fence's code; a lost
// lease has nothing to hand back.
// Only codes are printed or reported, never a path.

import {
  CAPTURE_POOL_VERSION,
  capturePage,
  capturePicture,
  type CaptureOptions,
  type CapturePool,
  type FenceCode,
  type PictureBrowser,
} from '../../packages/core-connectors/src/index.ts';
import {
  CAPTURE_WIDTHS,
  carryDueOnto,
  type BusinessId,
  type CaptureWidth,
  type Database,
} from '../../packages/core-records/src/index.ts';
import { printable, queueOf, type AgentCall, type Answer } from './claims.ts';
import type { ConfiguredSite } from './configured.ts';
import { carryPins, type PinsUncarried } from './review-carry.ts';

/** The purpose a person's approval gives the step that puts a review's capture on the queue. */
export const CAPTURE_PURPOSE = 'review_capture';

/** Captures taken a pass, however many wait: a review backlog never holds a correction back. */
export const CAPTURES_A_PASS = 1;

/** A browser whose window is `width` wide (`picture-browser.ts`). */
export type SizedBrowser = (width: CaptureWidth) => PictureBrowser;

export interface CaptureJob {
  readonly call: AgentCall;
  readonly db: Database;
  readonly business: BusinessId;
  /**
   * The fence's inputs: the agency's own pages (`reviewPool`), the resolver and the transport.
   * Its other pages and closed reviews are read from the rows for each capture, never taken here.
   */
  readonly capture: CaptureOptions;
  readonly browserAt: SizedBrowser;
}

/** A capture claim refused, or with no usable answer: the pass fails on it, as on an unread queue. */
export class CaptureUnclaimed extends Error {
  /** The refusal's code as it may be printed, or `CLAIM_FAULT`. */
  readonly code: string;

  constructor(code: string) {
    super(`the capture claim ended ${code}`);
    this.name = 'CaptureUnclaimed';
    this.code = code;
  }
}

/** The pool's reviews or bound page could not be read: the pass fails, nothing is fetched. */
export type PoolUnread = Error & { readonly code: 'POOL_UNREAD' };

const poolUnread = (): PoolUnread =>
  Object.assign(new Error('the capture pool could not be read'), {
    name: 'PoolUnread',
    code: 'POOL_UNREAD' as const,
  });

/** One capture step taken: its task, and `landed`, `carried` or the code it ended on. */
export interface Captured {
  readonly taskId: string;
  readonly outcome: string;
}

/**
 * The agency's own part of the fence's pool for review captures: the configured site's pages
 * when that site is the business's own, and nothing when it is a client's. A client's page is
 * added for its own capture only (`poolFor`).
 */
export const reviewPool = (site: ConfiguredSite, business: string): CapturePool => ({
  agencyPages: site.holder === business ? site.pages.map((page) => page.pageUrl) : [],
  otherPages: [],
  closedPoolReviews: [],
});

interface Asked {
  readonly revisionId: string;
  readonly pageUrl: string;
  readonly path: string;
  /** The task's client, or null for the business's own page. */
  readonly partyId: string | null;
}

/** The task's oldest revision with a width not yet landed, and the page its review is of. */
async function askedOn(
  db: Database,
  business: BusinessId,
  taskId: string,
): Promise<Asked | undefined> {
  return await db.withBusiness(business, async (tx) => {
    const [row] = await tx.query<{
      readonly revision_id: string;
      readonly page_url: string;
      readonly path: string;
      readonly party_id: string | null;
    }>(
      `select v.id as revision_id, c.page_url, c.path, c.party_id from public.review_captures k
         join public.review_revisions v on v.business_id = k.business_id and v.id = k.revision_id
         join public.reviews c on c.business_id = v.business_id and c.id = v.review_id
        where k.business_id = $1 and c.task_id = $2 and k.state <> 'landed'
        order by v.created_at, v.id limit 1`,
      [tx.businessId, taskId],
    );
    return row === undefined
      ? undefined
      : {
          revisionId: row.revision_id,
          pageUrl: row.page_url,
          path: row.path,
          partyId: typeof row.party_id === 'string' ? row.party_id : null,
        };
  });
}

/**
 * The task's newest revision when a carry onto it is still due: every width landed and a pin
 * before it not carried there. A read only: the carry's call judges it again under lock.
 */
async function carryOwedOn(
  db: Database,
  business: BusinessId,
  taskId: string,
): Promise<string | undefined> {
  return await db.withBusiness(business, async (tx) => {
    const [row] = await tx.query<{ readonly revision_id: string }>(
      `select v.id as revision_id from public.review_revisions v
         join public.reviews c on c.business_id = v.business_id and c.id = v.review_id
        where v.business_id = $1 and c.task_id = $2
        order by v.created_at desc, v.id desc limit 1`,
      [tx.businessId, taskId],
    );
    return row !== undefined && (await carryDueOnto(tx, row.revision_id))
      ? row.revision_id
      : undefined;
  });
}

/**
 * The fence's pool for this capture, read now: for a client's page, that page alone while the
 * client's site binds it, and the identities of the closed reviews of the pool the fence runs.
 * Undefined when they could not be read.
 */
async function poolFor(job: CaptureJob, asked: Asked): Promise<CapturePool | undefined> {
  const { agencyPages } = job.capture.pool;
  if (asked.partyId === null) return { agencyPages, otherPages: [], closedPoolReviews: [] };
  const read = await job.db
    .withBusiness(job.business, async (tx) => {
      const [row] = await tx.query<{
        readonly reviews: readonly string[];
        readonly bound: boolean;
      }>(
        `select array(select r.review from ops.capture_pool_reviews r
                       where r.pool_version = $1 order by r.review) as reviews,
                exists(select 1 from public.party_site_pages p
                        where p.business_id = $2 and p.holder = $3 and p.page_url = $4
                          and p.path = $5) as bound`,
        [CAPTURE_POOL_VERSION, tx.businessId, asked.partyId, asked.pageUrl, asked.path],
      );
      return row;
    })
    .catch(() => null);
  if (read === null || read === undefined || !Array.isArray(read.reviews)) return undefined;
  const otherPages = read.bound === true ? [asked.pageUrl] : [];
  return { agencyPages, otherPages, closedPoolReviews: read.reviews };
}

/** A refusal's code from the API, as it may be printed, or the fault it reads as when there is none. */
const codeOf = (answer: Answer, fault: string): string =>
  'refused' in answer ? printable(answer.refused) : fault;

interface Lease {
  readonly leaseId: string;
  readonly fence: number;
  readonly pickup: string;
}

interface Taken {
  readonly observation: object;
  readonly pictures: readonly (readonly [CaptureWidth, Uint8Array])[];
}

/** The observation and each width's picture, or the fence's code. */
async function taken(
  pageUrl: string,
  widths: readonly CaptureWidth[],
  capture: CaptureOptions,
  browserAt: SizedBrowser,
): Promise<Taken | FenceCode> {
  const observation = await capturePage(pageUrl, capture);
  if (!observation.ok) return observation.code;
  const pictures: (readonly [CaptureWidth, Uint8Array])[] = [];
  for (const width of widths) {
    // oxlint-disable-next-line no-await-in-loop -- one browser at a time
    const picture = await capturePicture(pageUrl, capture, browserAt(width));
    if (!picture.ok) return picture.code;
    pictures.push([width, picture.value.png]);
  }
  return { observation: observation.value, pictures };
}

/** A step's end that fails the pass after its hand-back. */
type PassFailing = CaptureUnclaimed | PinsUncarried | PoolUnread;

/**
 * Claim, capture and land under `lease`, then carry when a land answered `carryDue`; with no
 * width left to land, carry when one is still due: `landed`, `carried`, the code it stopped on,
 * or what fails the pass.
 */
async function captureUnder(
  job: CaptureJob,
  taskId: string,
  lease: Lease,
): Promise<string | PassFailing> {
  const { call } = job;
  const { leaseId, fence, pickup } = lease;
  const asked = await askedOn(job.db, job.business, taskId);
  if (asked === undefined) {
    const owed = await carryOwedOn(job.db, job.business, taskId);
    if (owed === undefined) return 'NO_CAPTURE_ASKED';
    return (await carryPins(call, lease, owed)) ?? 'carried';
  }
  const { revisionId } = asked;
  const claimed = await call('review.capture_claim', { leaseId, fence, revisionId }, pickup).catch(
    () => ({ fault: true }) as const,
  );
  if (!('detail' in claimed)) return new CaptureUnclaimed(codeOf(claimed, 'CLAIM_FAULT'));
  const handed = claimed.detail['widths'];
  const widths = CAPTURE_WIDTHS.filter((width) => Array.isArray(handed) && handed.includes(width));
  const pool = await poolFor(job, asked);
  if (pool === undefined) return poolUnread();
  const capture = await taken(asked.pageUrl, widths, { ...job.capture, pool }, job.browserAt);
  if (typeof capture === 'string') return capture;
  // The pictures took a while: the lease is renewed, or nothing lands.
  if (!('detail' in (await call('task.heartbeat', { leaseId, fence }, pickup)))) {
    return 'LEASE_LOST';
  }
  let carryDue = false;
  for (const [width, png] of capture.pictures) {
    const picture = Buffer.from(png).toString('base64');
    const body = { leaseId, fence, revisionId, width, picture, observation: capture.observation };
    // oxlint-disable-next-line no-await-in-loop -- one width at a time
    const landed = await call('review.capture_land', body, pickup);
    if (!('detail' in landed)) return codeOf(landed, 'LAND_FAULT');
    carryDue ||= landed.detail['carryDue'] === true;
  }
  return (carryDue ? await carryPins(call, lease, revisionId) : undefined) ?? 'landed';
}

/**
 * One queued capture step: picked up, captured under its lease, handed back and logged by its
 * task and code. An unclaimed capture, an uncarried pin or an unread pool throws after its
 * hand-back.
 */
async function captureStep(
  job: CaptureJob,
  entry: Readonly<Record<string, unknown>>,
): Promise<Captured | undefined> {
  const { call } = job;
  // A pickup whose answer is lost holds a lease nobody renews: it lapses and the sweep returns it.
  const picked = await call('task.pickup', { reservationId: entry['reservationId'] });
  if (!('detail' in picked)) return undefined;
  const taskId = String(entry['taskId']);
  const lease = {
    leaseId: String(picked.detail['leaseId']),
    fence: Number(picked.detail['fence']),
    pickup: String(picked.detail['credential']),
  };
  const ended = await captureUnder(job, taskId, lease).catch(() => 'CAPTURE_FAULT');
  const outcome = typeof ended === 'string' ? ended : ended.code;
  if (outcome !== 'LEASE_LOST') {
    const { leaseId, fence, pickup } = lease;
    const done = outcome === 'landed' || outcome === 'carried' ? 'completed' : 'failed';
    const body = { leaseId, fence, outcome: done, report: { capture: outcome } };
    // A hand-back that never answered leaves the lease to lapse.
    await call('task.handback', body, pickup).catch(() => null);
  }
  console.log(`review capture ${taskId} ${outcome}`);
  if (typeof ended !== 'string') throw ended;
  return { taskId, outcome };
}

/** The capture part of a pass: at most `CAPTURES_A_PASS` queued capture steps, in queue order. */
export const reviewCaptures = (job: CaptureJob) => async (): Promise<readonly Captured[]> => {
  const steps = (await queueOf(job.call))
    .filter((work) => work['purpose'] === CAPTURE_PURPOSE)
    .slice(0, CAPTURES_A_PASS);
  const captured: Captured[] = [];
  for (const entry of steps) {
    // oxlint-disable-next-line no-await-in-loop -- one capture at a time
    const step = await captureStep(job, entry);
    if (step !== undefined) captured.push(step);
  }
  return captured;
};
