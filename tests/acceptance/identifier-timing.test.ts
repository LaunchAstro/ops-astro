// SPDX-License-Identifier: AGPL-3.0-only
//
// Ledger row I04 as repeated, measured timing: for every identifier-bearing
// operation, a valid foreign identifier and a fabricated one must not be told
// apart by how long the refusal takes, as `identifier-negatives.test.ts` shows
// they cannot be told apart by status or body bytes. One sample each would say
// nothing (the L6 disposition's point about `verify-slice.mjs:102` and `:113`),
// so each operation is sent as alternating pairs after a discarded warm-up, and
// the two distributions are compared by a statistic written down below.
//
// Every sample must first be the operation's expected refusal code, so the
// comparison is between like answers and never a fast fault against a slow
// refusal. The last case is the non-vacuity check: the same comparator, fed a
// real operation with a delay injected on one arm, must flag it, which is the
// red a comparator that always said "within" could not produce.
//
// The requests go through the real HTTP application in process, against a real
// Postgres, so the time measured is the handler, the tenancy wrapper and the
// database lookups the two forms would differ in. It is not network timing.

import { C80_REQUEST, seedLiveCorrection } from './c80-bodies.ts';
import { LANDING, seedForeignPicture, seedForeignReview } from './c35-bodies.ts';
import { seedForeignChangeRequest } from './c57-bodies.ts';
import { seedForeignDocs } from './docs-recipes.ts';
import { FORM_CELLS, seedForeignForm } from './form-recipes.ts';
import { seedForeignTag, freshClientTag } from './tag-recipes.ts';
import { ABOUT, PAGE } from '../site/c80-sites.ts';
import { reviewRun } from './review-run-recipe.ts';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CommandName } from '../../packages/core-wire/src/surface.ts';
import { COMMAND_SURFACE } from '../../packages/core-wire/src/surface.ts';
import { PINNED_IDENTIFIER_OPERATIONS } from './operation-inventory.ts';
import { raiseInboxItem } from '../../packages/core-records/src/inbox/items.ts';
import { grantTo, type Member } from '../commands/fixture.ts';
import { ACCEPTED_PLAN, PROPOSAL, childProbe } from './role-case-bodies.ts';
import { targetKeyOf } from './role-case-harness.ts';
import { TARGET_FREE as TARGET_FREE_BODIES } from './cd-alternatives.ts';
import { siteBody } from './role-case-access-bodies.ts';
import { enrolCaller } from './cast.ts';
import { PACK_PROBE } from '../records/questionnaire-pack-made-up.ts';
import {
  MARK_READY_PROBE,
  REVIEW_PROBES,
  type ReviewName,
} from '../records/questionnaire-review-made-up.ts';
import { foreignConversation } from './foreign-conversation.ts';
import { foreignInvitation } from './foreign-invitation.ts';
import { foreignLaunch } from './foreign-launch.ts';
import { serverUrl, type AgentIdentity, type Caller } from './world.ts';
import { seedForeignAsset, UPLOAD } from './media-bodies.ts';
import { seedForeignReference, REFERENCE_UPLOAD, referenceImportBody } from './reference-bodies.ts';
import { createIdentWorld, type IdentWorld, type RawAnswer } from './ident-audit-cases.ts';

type Body = Readonly<Record<string, unknown>>;

type Presenter =
  | { readonly kind: 'person'; readonly caller: Caller }
  | { readonly kind: 'agent'; readonly identity: AgentIdentity; readonly credential?: string };

interface Cell {
  readonly op: CommandName;
  readonly operand: string;
  readonly by: Presenter;
  readonly code: string;
  /** For a command that refuses neither arm: the whole answer wanted, as a fault reads 'ok' too. */
  readonly detail?: Body;
  readonly foreign: () => Body;
  readonly fabricated: () => Body;
  /** Where the operand is the credential itself (AW-11's handback): one per arm. */
  readonly credentials?: { readonly foreign: string; readonly fabricated: () => string };
}

/** Pairs sent and thrown away first: connection pools, plans and JIT settle. */
const WARM_UP_PAIRS = 5;
/** Pairs measured per operation, each arm one sample per pair. */
const PAIRS = 30;
/** A person who is nobody's contact: the link writes name it beside a client. */
const NO_CONTACT = randomUUID();
/**
 * Two tests, and a pair of distributions is flagged only when both fail:
 *
 * - Mann-Whitney U, two-sided, normal approximation without tie correction:
 *   within while |z| <= 3.29 (p >= 0.001).
 * - Median difference: within while |median foreign - median fabricated| is at
 *   most the larger of 2 ms and 20 percent of the smaller median.
 *
 * The rank test alone is too sensitive on a loaded laptop: a steady 0.1 ms
 * drift in an in-process call is "significant" at n = 30 and says nothing a
 * caller over a network could use. The median bound alone ignores shape. A
 * real oracle, like the 15 ms delay the last case injects, fails both.
 */
const Z_LIMIT = 3.29;
const FLOOR_MS = 2;
const SHARE = 0.2;
/** The least delay injected on one arm to prove the comparator can say "outside". */
const INJECTED_MS = 15;
/**
 * The injected delay covers both the median bound and observed request jitter.
 * Scaling only the bound can leave the two rank distributions overlapping.
 */
const INJECTED_BOUNDS = 3;

/** The operations that name no identifier, from the list the matrix and SC2 case share. */
const TARGET_FREE: ReadonlySet<CommandName> = new Set(TARGET_FREE_BODIES.map(([op]) => op));
/** R5: Astra's review operands beside the correction it names. */
const REVIEW_BODY = { versionDigest: 'sha256:a-version', verdict: 'approve', review: 'reviewed' };

const NOBODY = 'text nobody should find in an audit row';
/** The ask an AW-05 answer names: the run is refused before any ask is read. */
const ASK_ID = randomUUID();
/** A tag no business has: the task is what the tag cells compare. */
const TAG = randomUUID();

interface Verdict {
  readonly foreignMedian: number;
  readonly fabricatedMedian: number;
  readonly z: number;
  readonly difference: number;
  readonly bound: number;
  readonly within: boolean;
}

const median = (values: readonly number[]): number => {
  const sorted = values.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? (sorted[middle] as number)
    : ((sorted[middle - 1] as number) + (sorted[middle] as number)) / 2;
};

/** Mann-Whitney z for `a` against `b`, ties given their average rank. */
function mannWhitneyZ(a: readonly number[], b: readonly number[]): number {
  const all = [...a.map((v) => ({ v, a: true })), ...b.map((v) => ({ v, a: false }))].toSorted(
    (x, y) => x.v - y.v,
  );
  let rankSumA = 0;
  for (let i = 0; i < all.length;) {
    let j = i;
    while (j + 1 < all.length && all[j + 1]?.v === all[i]?.v) j += 1;
    const rank = (i + j) / 2 + 1;
    for (let k = i; k <= j; k += 1) if (all[k]?.a === true) rankSumA += rank;
    i = j + 1;
  }
  const n1 = a.length;
  const n2 = b.length;
  const u = rankSumA - (n1 * (n1 + 1)) / 2;
  const sigma = Math.sqrt((n1 * n2 * (n1 + n2 + 1)) / 12);
  return (u - (n1 * n2) / 2) / sigma;
}

/** The recorded comparison: outside only when both the rank test and the median bound fail. */
function compare(foreign: readonly number[], fabricated: readonly number[]): Verdict {
  const foreignMedian = median(foreign);
  const fabricatedMedian = median(fabricated);
  const z = mannWhitneyZ(foreign, fabricated);
  const difference = Math.abs(foreignMedian - fabricatedMedian);
  const bound = Math.max(FLOOR_MS, SHARE * Math.min(foreignMedian, fabricatedMedian));
  const within = Math.abs(z) <= Z_LIMIT || difference <= bound;
  return { foreignMedian, fabricatedMedian, z, difference, bound, within };
}

function calibrationDelay(baseline: {
  foreign: readonly number[];
  fabricated: readonly number[];
}): number {
  const observed = [...baseline.foreign, ...baseline.fabricated];
  const spread = Math.max(...observed) - Math.min(...observed);
  const bound = compare(baseline.foreign, baseline.fabricated).bound;
  return Math.max(INJECTED_MS, Math.ceil(INJECTED_BOUNDS * Math.max(bound, spread)));
}

it('calibrates the injected delay against broad request jitter', () => {
  const foreign = Array.from({ length: PAIRS }, (_, index) => {
    if (index < 14) return 10;
    return index < 16 ? 30 : 500;
  });
  const baseline = { foreign, fabricated: foreign.toReversed() };
  const delay = calibrationDelay(baseline);
  const injected = baseline.fabricated.map((elapsed) => elapsed + delay);
  expect(compare(foreign, injected).within).toBe(false);
});

const line = (cell: Pick<Cell, 'op' | 'operand'>, n: number, v: Verdict): string =>
  `timing ${cell.op} ${cell.operand}: n=${String(n)} ` +
  `foreign median=${v.foreignMedian.toFixed(2)}ms fabricated median=${v.fabricatedMedian.toFixed(2)}ms ` +
  `z=${v.z.toFixed(2)} diff=${v.difference.toFixed(2)}ms bound=${v.bound.toFixed(2)}ms ` +
  (v.within ? 'within' : 'OUTSIDE');

const pause = async (ms: number): Promise<void> =>
  await new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/** An activation named at revision 1, as the seeded ones are (C52-A's cells). */
const atFirst = (activationId: string): Record<string, unknown> => ({
  activationId,
  expectedRevision: 1,
});

describe.skipIf(serverUrl === undefined)('identifier timing (I04)', () => {
  let w: IdentWorld;
  let table: readonly Cell[] = [];
  const sampled = new Set<CommandName>();
  const bearing = COMMAND_SURFACE.map((declaration) => declaration.name)
    .filter((name) => !TARGET_FREE.has(name))
    .toSorted();

  beforeAll(async () => {
    w = await createIdentWorld('ident_timing');
    // MP-6-2's revision and C80's decision read ask run:write, which the cast's
    // admin holds on no run; on the whole business, so a foreign task or
    // correction is judged by the handler.
    await w.h.world.db.app.withBusiness(w.h.world.alpha, async (tx) => {
      await grantTo(tx, w.h.world.ada as Member, 'write', undefined, false, 'run');
    });
    table = await cells();
  }, 180_000);
  afterAll(async () => {
    await w?.close();
  });

  async function send(by: Presenter, op: CommandName, body: Body): Promise<RawAnswer> {
    return by.kind === 'person'
      ? await w.person(by.caller, op, body)
      : await w.agent(by.identity, op, body, by.credential);
  }

  /** One timed request, its code checked against the cell's before it counts. */
  async function timed(
    cell: Cell,
    shape: Body,
    delay: number,
    arm: 'foreign' | 'fabricated',
  ): Promise<number> {
    const body = { operationId: randomUUID(), ...shape };
    const presented =
      cell.credentials === undefined || cell.by.kind === 'person'
        ? cell.by
        : {
            ...cell.by,
            credential:
              arm === 'foreign' ? cell.credentials.foreign : cell.credentials.fabricated(),
          };
    const start = performance.now();
    if (delay > 0) await pause(delay);
    const answer = await send(presented, cell.op, body);
    const took = performance.now() - start;
    expect(answer.code, `${cell.op} ${cell.operand}: ${answer.text}`).toBe(cell.code);
    if (cell.detail !== undefined)
      expect([answer.status, answer.body['detail']], answer.text).toStrictEqual([200, cell.detail]);
    return took;
  }

  /** Warm up, then alternate the arms, flipping which goes first on each pair. */
  async function sample(
    cell: Cell,
    fabricatedDelay = 0,
  ): Promise<{ foreign: number[]; fabricated: number[] }> {
    const foreign: number[] = [];
    const fabricated: number[] = [];
    /* eslint-disable no-await-in-loop -- the samples are sequential by design */
    for (let pair = 0; pair < WARM_UP_PAIRS + PAIRS; pair += 1) {
      const keep = pair >= WARM_UP_PAIRS;
      const runForeign = async (): Promise<void> => {
        const took = await timed(cell, cell.foreign(), 0, 'foreign');
        if (keep) foreign.push(took);
      };
      const runFabricated = async (): Promise<void> => {
        const took = await timed(cell, cell.fabricated(), fabricatedDelay, 'fabricated');
        if (keep) fabricated.push(took);
      };
      if (pair % 2 === 0) {
        await runForeign();
        await runFabricated();
      } else {
        await runFabricated();
        await runForeign();
      }
    }
    /* eslint-enable no-await-in-loop */
    return { foreign, fabricated };
  }

  /** A group conversation of bravo's, started by bravo's admin through the command. */
  async function bravoConversation(): Promise<string> {
    const { world } = w.h;
    const bram = w.foreign.admin;
    const bix = await enrolCaller(world.db, world.bravo, 'bravo', 'bix', {
      membership: true,
      actions: [],
      collections: [],
    });
    await world.db.app.withBusiness(world.bravo, async (tx) => {
      await grantTo(tx, bram as unknown as Member, 'comment', undefined, false, 'chat');
    });
    const started = await w.person(
      bram,
      'chat.start_group',
      { name: 'bravo timing', members: [world.bea.personId, bix.personId] },
      'bravo',
    );
    const id = (started.body['detail'] as Body | undefined)?.['conversationId'];
    if (typeof id !== 'string') throw new Error(`bravo started no group: ${started.text}`);
    return id;
  }

  /** The cells: the record-targeted operations, then those with their own operand. */
  // eslint-disable-next-line max-lines-per-function -- one table, built in one place
  async function cells(): Promise<readonly Cell[]> {
    const ada: Presenter = { kind: 'person', caller: w.h.world.ada };
    const f = w.foreign;
    const onRecord: Readonly<Partial<Record<CommandName, Body>>> = {
      'task.update': { fields: { title: NOBODY } },
      'task.reopen': { reason: NOBODY },
      'task.set_state': { stateId: randomUUID() },
      'task.comment': { body: NOBODY, audience: 'internal' },
      'task.edit_comment': { commentId: randomUUID(), body: NOBODY },
      'task.delete_comment': { commentId: randomUUID() },
      'task.propose': { ...PROPOSAL, payload: { instruction: NOBODY } },
      'task.assign': { fields: { assignee: w.h.world.mia.personId } },
      'task.triage': { fields: { intake_state: 'accepted' } },
      'task.set_stage': { fields: { stage: 'drafting' } },
      'task.set_party': { fields: { client: randomUUID() } },
      'task.set_audience': { fields: { client_visible: true } },
      'task.set_scores': { fields: { impact: 5 } },
      'task.set_adhoc': { fields: { ad_hoc: true } },
      'task.set_category': { fields: { category: 'seo' } },
      'task.share_with_client': {},
      'task.revoke_client_share': {},
      'task.confirm_delete': { requestId: randomUUID() },
      'task.decline_delete': { requestId: randomUUID() },
      'task.reparent': { parentId: null },
      'task.move': { board: null, boardSection: null },
      'task.rank': { afterId: w.h.alphaTask.id },
      'task.set_type': { taskType: 'build' },
      'map.scope': { client: randomUUID() },
      'map.revise': { notes: NOBODY },
      'task.set_blocking': { blockedBy: [] },
      'map.graduate': { patchId: randomUUID(), tickets: [{ title: NOBODY, type: 'task' }] },
      'task.resolve': { answer: NOBODY, gist: 'a gist nobody should find' },
      'task.close_out_of_scope': { reason: NOBODY },
    };
    // Named by `recordId` (`targetKeyOf`): task.receipt names its task by
    // `attemptId` and has its own cell below.
    const targeted = COMMAND_SURFACE.filter(
      (declaration) => targetKeyOf(declaration) === 'recordId',
    );
    const out: Cell[] = targeted.map((declaration) => {
      const extra = onRecord[declaration.name] ?? {};
      const revision = declaration.kind === 'read' ? {} : { expectedRevision: 1 };
      return {
        op: declaration.name,
        operand: 'recordId',
        by: ada,
        code: 'NOT_FOUND',
        foreign: () => ({ recordId: f.task.id, ...revision, ...extra }),
        fabricated: () => ({ recordId: randomUUID(), ...revision, ...extra }),
      };
    });
    const byAda = (
      op: CommandName,
      operand: string,
      foreignId: string,
      body: (id: string) => Body,
    ) =>
      out.push({
        op,
        operand,
        by: ada,
        code: 'NOT_FOUND',
        foreign: () => body(foreignId),
        fabricated: () => body(randomUUID()),
      });
    const decision = { decision: 'approve', note: NOBODY };
    out.push({
      op: 'task.decide',
      operand: 'gateId',
      by: ada,
      code: 'NOT_FOUND',
      foreign: () => ({ gateId: f.proposal.gateId, versionId: f.proposal.versionId, ...decision }),
      fabricated: () => ({ gateId: randomUUID(), versionId: randomUUID(), ...decision }),
    });
    // C80: a correction of bravo's, and a request worked under bravo's task.
    const theirs = await seedLiveCorrection(w.h.world.db.app, w.h.world.bravo, f.task.id, f.admin);
    out.push(
      {
        op: 'live_correction.decide',
        operand: 'correctionId',
        by: ada,
        code: 'NOT_FOUND',
        foreign: () => ({ ...theirs, decision: 'approve' }),
        fabricated: () => ({
          correctionId: randomUUID(),
          versionId: randomUUID(),
          decision: 'approve',
        }),
      },
      {
        op: 'live_correction.read',
        operand: 'correctionId',
        by: ada,
        code: 'NOT_FOUND',
        foreign: () => ({ correctionId: theirs.correctionId }),
        fabricated: () => ({ correctionId: randomUUID() }),
      },
      {
        op: 'live_correction.receipts',
        operand: 'correctionId',
        by: ada,
        code: 'NOT_FOUND',
        foreign: () => ({ correctionId: theirs.correctionId }),
        fabricated: () => ({ correctionId: randomUUID() }),
      },
      {
        op: 'live_correction.revert',
        operand: 'correctionId',
        by: ada,
        code: 'NOT_FOUND',
        foreign: () => ({ correctionId: theirs.correctionId }),
        fabricated: () => ({ correctionId: randomUUID() }),
      },
      {
        op: 'live_correction.record_review',
        operand: 'correctionId',
        by: ada,
        code: 'NOT_FOUND',
        foreign: () => ({ correctionId: theirs.correctionId, ...REVIEW_BODY }),
        fabricated: () => ({ correctionId: randomUUID(), ...REVIEW_BODY }),
      },
    );
    // C35: a review of bravo's and its revision, and a page open on bravo's task.
    const review = await seedForeignReview(w.h.world.db.admin, w.h.world.bravo, f.task.id, f.admin);
    byAda('review.read', 'reviewId', review.reviewId, (reviewId) => ({ reviewId }));
    byAda('review.capture', 'revisionId', review.revisionId, (revisionId) => ({ revisionId }));
    const approval = { digest: 'sha256:0', response: 'approve' };
    byAda('review.decide', 'reviewId', review.reviewId, (reviewId) => ({ ...approval, reviewId }));
    const astra = { digest: 'sha256:0', verdict: 'approve', review: 'r' };
    byAda('review.record_astra_review', 'reviewId', review.reviewId, (reviewId) => ({
      ...astra,
      reviewId,
    }));
    const page = { pageUrl: PAGE, path: ABOUT, sourceRevision: 'r' };
    byAda('review.open', 'taskId', f.task.id, (taskId) => ({ ...page, taskId }));
    // A picture bravo's worker landed on that revision, under bravo's lease.
    const db = w.h.world.db.admin;
    const picture = await seedForeignPicture(
      db,
      w.h.world.bravo,
      review.revisionId,
      f.picked,
      f.admin,
    );
    byAda('review.picture', 'pictureId', picture, (pictureId) => ({ pictureId }));
    const spot = {
      type: 'FragmentSelector',
      conformsTo: 'http://www.w3.org/TR/media-frags/',
      value: 'xywh=0,0,9,9',
    };
    byAda('review.pin_comment', 'revisionId', review.revisionId, (revisionId) => ({
      revisionId,
      width: 1480,
      selector: [spot],
      body: 'b',
      audience: 'internal',
    }));
    // C57: bravo's task named as the pin, and a change request of bravo's.
    const change = await seedForeignChangeRequest(
      w.h.world.db.admin,
      w.h.world.bravo,
      { reviewId: review.reviewId, taskId: f.task.id },
      f.admin,
    );
    byAda('review.propose_change', 'commentId', f.task.id, (commentId) => ({
      commentId,
      text: 't',
    }));
    byAda('review.decide_change', 'changeRequestId', change, (changeRequestId) => ({
      changeRequestId,
      decision: 'approve',
    }));
    // #2123: an upload started on bravo's media review, and bravo's task as the start's.
    const asset = await seedForeignAsset(db, w.h.world.bravo, review.reviewId, f.admin);
    byAda('media.upload_start', 'taskId', f.task.id, (taskId) => ({ taskId, ...UPLOAD }));
    byAda('media.upload_parts', 'assetId', asset, (assetId) => ({ assetId, want: 1 }));
    byAda('media.upload_complete', 'assetId', asset, (assetId) => ({ assetId }));
    byAda('media.upload_abandon', 'assetId', asset, (assetId) => ({ assetId }));
    const request = C80_REQUEST;
    out.push({
      op: 'live_correction.request',
      operand: 'taskId',
      by: ada,
      code: 'NOT_FOUND',
      foreign: () => ({ ...request, taskId: f.task.id }),
      fabricated: () => ({ ...request, taskId: randomUUID() }),
    });
    const accept = { ...ACCEPTED_PLAN, note: NOBODY };
    out.push({
      op: 'task.accept_plan',
      operand: 'gateId',
      by: ada,
      code: 'NOT_FOUND',
      foreign: () => ({ gateId: f.proposal.gateId, versionId: f.proposal.versionId, ...accept }),
      fabricated: () => ({ gateId: randomUUID(), versionId: randomUUID(), ...accept }),
    });
    byAda('task.board', 'board', f.task.id, (board) => ({ board }));
    const conversation = await foreignConversation(w.h.world.db.admin, w.h.world.bravo);
    byAda('conversation.read', 'conversationId', conversation, (conversationId) => ({
      conversationId,
    }));
    byAda('conversation.allowance', 'conversationId', conversation, (conversationId) => ({
      conversationId,
    }));
    byAda('conversation.message', 'conversationId', conversation, (conversationId) => ({
      conversationId,
      body: NOBODY,
    }));
    byAda('conversation.rename', 'conversationId', conversation, (conversationId) => ({
      conversationId,
      title: NOBODY,
    }));
    byAda('conversation.set_scope', 'conversationId', conversation, (conversationId) => ({
      conversationId,
      page: null,
    }));
    byAda('conversation.models', 'conversationId', conversation, (conversationId) => ({
      conversationId,
    }));
    byAda('conversation.set_model', 'conversationId', conversation, (conversationId) => ({
      conversationId,
      model: null,
    }));
    for (const op of ['conversation.archive', 'conversation.unarchive'] as const) {
      byAda(op, 'conversationId', conversation, (conversationId) => ({ conversationId }));
    }
    // C39-T: bravo's pending invitation, resent or revoked from alpha.
    const invitation = await foreignInvitation(w.h.world.db.admin, w.h.world.bravo);
    for (const op of ['invitation.resend', 'invitation.revoke'] as const) {
      byAda(op, 'invitationId', invitation, (invitationId) => ({ invitationId }));
    }
    byAda('task.restore', 'batchId', f.batchId, (batchId) => ({ batchId }));
    // MP-4-6: a task names what is timed, an entry what is noted or deleted.
    byAda('time.start', 'taskId', f.task.id, (taskId) => ({ taskId }));
    byAda('time.stop', 'taskId', f.task.id, (taskId) => ({ taskId }));
    byAda('time.log', 'taskId', f.task.id, (taskId) => ({ taskId, duration: '5', note: NOBODY }));
    byAda('time.set_note', 'entryId', f.entryId, (entryId) => ({ entryId, note: NOBODY }));
    byAda('time.delete', 'entryId', f.entryId, (entryId) => ({ entryId }));
    // MP-4-11: the task names what is tagged.
    byAda('task.add_tag', 'recordId', f.task.id, (recordId) => ({ recordId, tagId: TAG }));
    byAda('task.remove_tag', 'recordId', f.task.id, (recordId) => ({ recordId, tagId: TAG }));
    // #2209: bravo's tag named in an alpha archive, and in an alpha unarchive.
    const foreignTag = await seedForeignTag(w.h.world.db.admin, w.h.world.bravo, f.admin);
    byAda('tag.archive', 'tagId', foreignTag, (tagId) => ({ tagId }));
    byAda('tag.unarchive', 'tagId', foreignTag, (tagId) => ({ tagId }));
    const foreignClientTag = await freshClientTag({
      asPerson: (name, body) => w.person(f.admin, name, body, 'bravo'),
    });
    for (const op of ['client_tag.rename', 'client_tag.delete'] as const) {
      const body = (tagRecordId: string) => ({
        tagRecordId,
        expectedRevision: 1,
        ...(op === 'client_tag.rename' ? { name: NOBODY } : {}),
      });
      out.push({
        op,
        operand: 'tagRecordId',
        by: ada,
        code: 'CLIENT_TAG_NOT_FOUND',
        foreign: () => body(foreignClientTag),
        fabricated: () => body(randomUUID()),
      });
    }
    // Docs (#2493): bravo's folder and page, each NOT_FOUND as a fabricated one is.
    const docs = await seedForeignDocs(w.h.world.db.admin, w.h.world.bravo, f.admin);
    byAda('docs.create_folder', 'parentId', docs.folderId, (parentId) => ({ name: 't', parentId }));
    byAda('docs.create_page', 'folderId', docs.folderId, (folderId) => ({
      folderId,
      title: 't',
      body: 't',
    }));
    byAda('docs.update_page', 'pageId', docs.pageId, (pageId) => ({
      pageId,
      expectedVersion: 1,
      body: 't',
    }));
    // #2514: bravo's folder renamed or moved.
    byAda('docs.rename_folder', 'folderId', docs.folderId, (folderId) => ({ folderId, name: 't' }));
    byAda('docs.move_folder', 'folderId', docs.folderId, (folderId) => ({ folderId }));
    byAda('docs.page', 'pageId', docs.pageId, (pageId) => ({ pageId }));
    // #4234: bravo's page named as an alpha voice pack's.
    byAda('voice_pack.page', 'pageId', docs.pageId, (pageId) => ({ pageId }));
    byAda('voice_pack.publish_page', 'pageId', docs.pageId, (pageId) => ({
      pageId,
      expectedVersion: 1,
      ...MARK_READY_PROBE,
    }));
    // MP-4-8: the old task names what is duplicated; the copy goes to no client.
    byAda('task.duplicate', 'recordId', f.task.id, (recordId) => ({
      recordId,
      client: null,
      title: NOBODY,
      stepNames: [],
    }));
    // #4204: bravo's form made in the app.
    const form = await seedForeignForm(w.h.world.db.admin, w.h.world.bravo, f.admin);
    for (const [op, body] of FORM_CELLS) byAda(op, 'formId', form, body);
    byAda('grant.revoke', 'grantId', f.grantId, (grantId) => ({ grantId }));
    byAda('secret.clear', 'secretId', f.secretId, (secretId) => ({ secretId }));
    byAda('agent.rename', 'agentId', f.agentId, (agentId) => ({ agentId, name: 'Away' }));
    byAda('connector.repair', 'connectionId', f.connectionId, (connectionId) => ({
      connectionId,
    }));
    // MP-14-10a: bravo's mandate, class and client named in an alpha change.
    const ceiling = { amountMinor: 100, currency: 'AUD' };
    const expiresAt = new Date(Date.now() + 86_400_000).toISOString();
    byAda('mandate.revoke', 'mandateId', f.mandateId, (mandateId) => ({ mandateId }));
    byAda('graduation.promote', 'classId', f.classId, (classId) => ({
      classId,
      ceiling,
      expiresAt,
    }));
    byAda('graduation.demote', 'classId', f.classId, (classId) => ({ classId }));
    byAda('mandate.file', 'clientId', f.clientId, (clientId) => ({
      clientId,
      draftId: randomUUID(),
      classes: ['social.post'],
      ceiling,
      expiresAt,
      label: NOBODY,
    }));
    byAda('access.revoke', 'grantId', f.grantId, (grantId) => ({ grantId }));
    byAda('access.grant', 'holderId', f.admin.personId as string, (holderId) => ({
      holderId,
      collection: 'task',
      action: 'read',
    }));
    // #2559: bravo's person named in an alpha Give staff access.
    byAda('access.grant_preset', 'holderId', f.admin.personId as string, (holderId) => ({
      holderId,
      preset: 'staff',
    }));
    byAda('access.end', 'holderId', f.admin.personId as string, (holderId) => ({ holderId }));
    // C59: bravo's person named in an alpha authenticator reset.
    byAda('access.reset_factor', 'holderId', f.admin.personId as string, (holderId) => ({
      holderId,
    }));
    // C60: bravo's client named in an alpha privacy change.
    byAda('client.set_privacy', 'clientId', f.clientId, (clientId) => ({
      clientId,
      modelEgress: false,
      providers: [],
      handlesHealth: false,
      noAgentEdits: true,
    }));
    // #2316: bravo's client named in an alpha site binding.
    byAda('client.bind_site', 'clientId', f.clientId, (clientId) => ({ clientId, ...siteBody() }));
    // #2209: bravo's client named in an alpha archive, and in an alpha unarchive.
    byAda('client.archive', 'clientId', f.clientId, (clientId) => ({ clientId }));
    byAda('client.unarchive', 'clientId', f.clientId, (clientId) => ({ clientId }));
    // #2642: bravo's client record read, and its facts changed, from alpha.
    byAda('record.get', 'recordId', f.clientId, (recordId) => ({ recordId }));
    byAda('enquiry.list', 'clientId', f.clientId, (clientId) => ({ clientId }));
    byAda('record.update', 'recordId', f.clientId, (recordId) => ({
      recordId,
      expectedRevision: 1,
      fields: { tier: 'G' },
    }));
    // #2644: bravo's client named in an alpha contact add, and in each link write.
    byAda('record.create', 'clientRecordId', f.clientId, (clientRecordId) => ({
      type: 'person',
      clientRecordId,
      fields: { name: 'A timed contact' },
    }));
    // The person named is no contact of a client by that id, foreign or fabricated alike.
    for (const op of ['record.link', 'record.unlink', 'record.set_main_contact'] as const) {
      out.push({
        op,
        operand: 'recordId',
        by: ada,
        code: 'CONTACT_NOT_OF_THIS_CLIENT',
        foreign: () => ({ recordId: f.clientId, contactRecordId: NO_CONTACT }),
        fabricated: () => ({ recordId: randomUUID(), contactRecordId: NO_CONTACT }),
      });
    }
    // #2643: bravo's client record named in an alpha Xero contact paste.
    byAda('record.set_external_id', 'recordId', f.clientId, (recordId) => ({
      recordId,
      sourceSystem: 'xero',
      sourceId: '3f2504e0-4f89-41d3-9a0c-0305e82c3301',
    }));
    byAda('delegation.revoke', 'delegationId', f.picked.delegationId, (delegationId) => ({
      delegationId,
    }));
    byAda('legal.approve_version', 'versionId', f.legalVersionId, (versionId) => ({
      versionId,
      digest: '0'.repeat(64),
    }));
    byAda('legal.publish_version', 'versionId', f.legalVersionId, (versionId) => ({ versionId }));
    byAda('credential.revoke', 'credentialId', f.credentialId, (credentialId) => ({
      credentialId,
    }));
    byAda('onboarding.read', 'clientId', f.clientId, (clientId) => ({ clientId }));
    byAda('onboarding.start', 'clientId', f.clientId, (clientId) => ({
      clientId,
      templateKey: 'standard',
    }));
    const reference = await seedForeignReference(db, w.h.world.bravo, f.clientId, f.admin);
    byAda('reference.import', 'clientId', f.clientId, (clientId) => referenceImportBody(clientId));
    byAda('reference.upload_start', 'clientId', f.clientId, (clientId) => ({
      clientId,
      ...REFERENCE_UPLOAD,
    }));
    byAda('reference.list', 'clientId', f.clientId, (clientId) => ({ clientId }));
    byAda('reference.sign_read', 'referenceId', reference, (referenceId) => ({ referenceId }));
    byAda('reference.remove', 'referenceId', reference, (referenceId) => ({ referenceId }));
    byAda('reference.upload_parts', 'referenceId', reference, (referenceId) => ({ referenceId }));
    byAda('reference.upload_complete', 'referenceId', reference, (referenceId) => ({
      referenceId,
    }));
    byAda('reference.annotate', 'referenceId', reference, (referenceId) => ({
      referenceId,
      field: 'likes',
      value: 'A probe',
    }));
    // #2715: bravo's client named in an alpha brand voice answer and read.
    byAda('questionnaire.answer', 'clientId', f.clientId, (clientId) => ({
      clientId,
      version: 'voice-2026-10-22-v5',
      questionCode: 'q_9b3091711feb',
      value: { main: 'A timed answer', followup: '', note: '' },
    }));
    byAda('client.ai_permission', 'clientId', f.clientId, (clientId) => ({ clientId }));
    byAda('client.set_ai_permission', 'clientId', f.clientId, (clientId) => ({
      clientId,
      enabled: false,
    }));
    byAda('questionnaire.get', 'clientId', f.clientId, (clientId) => ({ clientId }));
    byAda('questionnaire.handoff', 'clientId', f.clientId, (clientId) => ({ clientId }));
    // Bravo's client named in an alpha brand voice submit.
    byAda('questionnaire.submit', 'clientId', f.clientId, (clientId) => ({ clientId }));
    // Bravo's client named in an alpha brand voice upgrade.
    byAda('questionnaire.upgrade', 'clientId', f.clientId, (clientId) => ({
      clientId,
      toVersion: 'voice-2026-10-22-v5',
    }));
    // Bravo's client named in an alpha voice pack.
    byAda('voice_pack.feedback', 'clientId', f.clientId, (clientId) => ({ clientId }));
    byAda('voice_pack.portrait', 'clientId', f.clientId, (clientId) => ({
      ...MARK_READY_PROBE,
      clientId,
      portrait: 'A probe',
    }));
    byAda('voice_pack.mark_ready', 'clientId', f.clientId, (clientId) => ({
      ...MARK_READY_PROBE,
      clientId,
    }));
    byAda('voice_pack.get', 'clientId', f.clientId, (clientId) => ({ clientId }));
    byAda('voice_pack.publish', 'clientId', f.clientId, (clientId) => ({
      clientId,
      ...PACK_PROBE,
    }));
    // Bravo's client named in an alpha review of a voice pack.
    for (const name of Object.keys(REVIEW_PROBES) as ReviewName[])
      byAda(name, 'clientId', f.clientId, (clientId) => ({ ...REVIEW_PROBES[name], clientId }));
    // Bravo's client named in an alpha client login's invite, resend, revoke and read.
    byAda('client_login.invite', 'clientId', f.clientId, (clientId) => ({
      clientId,
      contactRecordId: NO_CONTACT,
    }));
    byAda('client_login.resend', 'clientId', f.clientId, (clientId) => ({ clientId }));
    byAda('client_login.revoke', 'clientId', f.clientId, (clientId) => ({ clientId }));
    byAda('client_login.get', 'clientId', f.clientId, (clientId) => ({ clientId }));
    // Bravo's client named in an alpha copy of the voice app's answers.
    byAda('questionnaire.import', 'clientId', f.clientId, (clientId) => ({
      clientId,
      spaceCode: 'space-probe',
      version: 'voice-2026-10-22-v5',
      answers: { q_9b3091711feb: { main: 'A copy never made', followup: '', note: '' } },
      submittedAt: null,
      referenceCount: 0,
      apply: true,
    }));
    byAda('onboarding.restart', 'recordId', f.stepTaskId, (recordId) => ({ recordId }));
    byAda('onboarding.step_result', 'recordId', f.stepTaskId, (recordId) => ({
      recordId,
      outcome: 'done',
      result: 'a result aimed abroad',
    }));
    // C33: bravo's version and definition named in an alpha change and release.
    byAda('activation.change', 'versionId', f.automation.versionId, (versionId) => ({
      versionId,
      mode: 'manual',
      enabled: false,
    }));
    byAda('definition.release', 'definitionId', f.automation.definitionId, (definitionId) => ({
      definitionId,
      contentDigest: 'e'.repeat(64),
      contentSize: 1,
      inputs: [],
      operations: [],
      modes: ['manual'],
    }));
    // C52-A: bravo's activation and approval named in an alpha adoption, rollback, turn-off and revoke.
    const at = atFirst;
    byAda('activation.adopt', 'activationId', f.automation.activationId, (activationId) => ({
      ...at(activationId),
      versionId: f.alphaVersionId,
    }));
    byAda('activation.roll_back', 'activationId', f.automation.activationId, at);
    byAda('activation.turn_off', 'activationId', f.automation.activationId, at);
    // #1741: bravo's activation named in an alpha history read.
    byAda('automation.history', 'activationId', f.automation.activationId, (activationId) => ({
      activationId,
    }));
    byAda('approval.revoke', 'approvalId', f.automation.approvalId, (approvalId) => ({
      approvalId,
    }));
    const own = await w.propose('a lineage the timing cells name');
    byAda('task.cancel', 'lineageId', f.proposal.lineageId, (lineageId) => ({
      recordId: own.task.id,
      lineageId,
      reason: NOBODY,
    }));
    byAda('task.restart', 'lineageId', f.proposal.lineageId, (lineageId) => ({
      recordId: own.task.id,
      lineageId,
    }));
    byAda('task.receipt', 'attemptId', f.picked.attemptId, (attemptId) => ({ attemptId }));
    byAda('budget.top_up', 'recordId', f.proposal.task.id, (recordId) => ({
      recordId,
      amountMinor: 100,
      fromMaximumMinor: 0,
    }));
    byAda('budget.record_outcome', 'attemptId', f.picked.attemptId, (attemptId) => ({
      recordId: f.proposal.task.id,
      attemptId,
      outcome: 'happened',
    }));
    byAda('budget.write_off', 'attemptId', f.picked.attemptId, (attemptId) => ({
      recordId: f.proposal.task.id,
      attemptId,
      amountMinor: 0,
      reason: 'identifier timing',
    }));
    // AW-05's answers name the task and the run on it: bravo's run, the one
    // its pickup claimed, beside alpha's own task.
    const [bravoRun] = await w.h.world.db.admin.execute<{ readonly run_id: string }>(
      'select run_id from public.reservations where id = $1',
      [f.picked.reservationId],
    );
    byAda('run.top_up', 'runId', String(bravoRun?.run_id), (runId) => ({
      recordId: own.task.id,
      runId,
      askId: ASK_ID,
      amountMinor: 100,
      currency: 'AUD',
    }));
    byAda('run.end_at_budget_stop', 'runId', String(bravoRun?.run_id), (runId) => ({
      recordId: own.task.id,
      runId,
      askId: ASK_ID,
    }));
    byAda('run.revise_state', 'runId', String(bravoRun?.run_id), (runId) => ({
      recordId: own.task.id,
      runId,
      expectedVersion: 0,
      knowledge: [NOBODY],
      unknowns: [],
    }));
    // Bravo's proposal raised its holders an inbox item (INB-1b); stamping it
    // from alpha is the same NOT_FOUND as stamping an item that never existed.
    const [bravoItem] = await w.h.world.db.admin.execute<{ id: string }>(
      'select id from public.inbox_items where fact_id = $1 order by id limit 1',
      [f.proposal.gateId],
    );
    if (bravoItem === undefined) throw new Error('bravo raised no inbox item to aim at');
    byAda('inbox.seen', 'itemId', bravoItem.id, (itemId) => ({ itemId }));
    // #4055: a list refuses nothing; an entry that is not the caller's closes nothing, untold.
    out.push({
      op: 'inbox.mark_read',
      operand: 'itemIds',
      by: ada,
      code: 'ok',
      detail: { closed: 0 },
      foreign: () => ({ itemIds: [bravoItem.id] }),
      fabricated: () => ({ itemIds: [randomUUID()] }),
    });
    byAda('task.mark_read', 'recordId', f.task.id, (recordId) => ({
      recordId,
      upTo: new Date().toISOString(),
    }));
    // C71-D and C71-G: bravo's people and bravo's group, named from alpha.
    const bravoGroup = await bravoConversation();
    const mia = w.h.world.mia.personId;
    const bram = f.admin.personId as string;
    byAda('chat.send_direct', 'teammateId', bram, (teammateId) => ({ teammateId, body: NOBODY }));
    byAda('chat.start_group', 'members', bram, (id) => ({ name: 'timing', members: [mia, id] }));
    const inGroup: readonly [CommandName, Body][] = [
      ['chat.messages', {}],
      ['chat.mark_read', { upTo: new Date().toISOString() }],
      ['chat.send_group', { body: NOBODY }],
      ['chat.rename_group', { name: 'timing' }],
      ['chat.change_members', { add: [mia] }],
      ['chat.leave', {}],
      ['chat.join', {}],
    ];
    for (const [op, extra] of inGroup) {
      byAda(op, 'conversationId', bravoGroup, (conversationId) => ({ conversationId, ...extra }));
    }
    const foreignMessage = await w.person(
      w.foreign.admin,
      'chat.send_group',
      {
        conversationId: bravoGroup,
        body: NOBODY,
      },
      'bravo',
    );
    const messageId = (foreignMessage.body['detail'] as Body | undefined)?.['commentId'];
    if (typeof messageId !== 'string') throw new Error('bravo wrote no timing message');
    byAda('chat.react', 'messageId', messageId, (id) => ({
      messageId: id,
      emoji: '👍',
      present: true,
    }));
    out.push({
      op: 'task.pickup',
      operand: 'reservationId',
      by: { kind: 'agent', identity: w.h.world.agent },
      code: 'RESERVATION_NOT_CLAIMABLE',
      foreign: () => ({ reservationId: f.picked.reservationId }),
      fabricated: () => ({ reservationId: randomUUID() }),
    });
    // The agent's take, on its own login: bravo's real launch and a made-up one.
    const bravoLaunch = await foreignLaunch(w);
    out.push({
      op: 'task.take_launch',
      operand: 'launchId',
      by: { kind: 'agent', identity: w.h.world.agent },
      code: 'SCOPE_NOT_GRANTED',
      foreign: () => ({ launchId: bravoLaunch }),
      fabricated: () => ({ launchId: randomUUID() }),
    });
    const picked = await w.pickUp(w.h.world.agent, 'the timing agent’s own work');
    const agent: Presenter = {
      kind: 'agent',
      identity: w.h.world.agent,
      credential: picked.credential,
    };
    const byLease: readonly [CommandName, Body][] = [
      ['task.heartbeat', {}],
      ['task.dispatch', {}],
      ['task.observe', { attemptId: randomUUID() }],
      ['task.check', { name: NOBODY, outcome: 'passed' }],
      ['task.handback', { outcome: 'completed', report: { wrote: NOBODY } }],
      [
        'model.call',
        {
          operation: 'model.replay_compose',
          fields: [{ name: 'tone', source: 'business_internal', value: NOBODY }],
        },
      ],
      ['run.delegate_child', childProbe(w.h.world.agent.actorId)],
      ['run.end', { endCode: 'TOOL_REFUSED' }],
      // C35's claim, land and carry: the lease is compared, the revision one no form reaches.
      ['review.capture_claim', { revisionId: randomUUID() }],
      ['review.capture_land', { revisionId: randomUUID(), ...LANDING }],
      ['review.carry_pins', { revisionId: randomUUID() }],
    ];
    // The helper's handback: another business's real credential, and a made-up one.
    out.push({
      op: 'run.child_handback',
      operand: 'credential',
      by: { kind: 'agent', identity: w.h.world.agent },
      code: 'DELEGATION_NOT_LIVE',
      foreign: () => ({ outcome: 'completed' }),
      fabricated: () => ({ outcome: 'completed' }),
      credentials: { foreign: f.picked.credential, fabricated: () => randomUUID() },
    });
    for (const [op, extra] of byLease) {
      out.push({
        op,
        operand: 'leaseId',
        by: agent,
        code: 'LEASE_NOT_OWNED',
        foreign: () => ({ leaseId: f.picked.leaseId, fence: f.picked.fence, ...extra }),
        fabricated: () => ({ leaseId: randomUUID(), fence: 1, ...extra }),
      });
    }
    // #2117: the worker's own lease, naming bravo's change request or a made-up one.
    out.push({
      op: 'review.make_change_task',
      operand: 'changeRequestId',
      by: agent,
      code: 'NOT_FOUND',
      foreign: () => ({ leaseId: picked.leaseId, fence: picked.fence, changeRequestId: change }),
      fabricated: () => ({
        leaseId: picked.leaseId,
        fence: picked.fence,
        changeRequestId: randomUUID(),
      }),
    });
    const run = await reviewRun(w);
    out.push({
      op: 'review.record_run_review',
      operand: 'revisionId',
      by: { kind: 'agent', identity: run.agent, credential: run.credential },
      code: 'NOT_FOUND',
      foreign: () => ({ ...run.body, revisionId: review.revisionId }),
      fabricated: () => ({ ...run.body, revisionId: randomUUID() }),
    });
    return out;
  }

  it('covers every independently pinned identifier-bearing operation', () => {
    const names = table.map((cell) => cell.op);
    expect(names.toSorted()).toStrictEqual(PINNED_IDENTIFIER_OPERATIONS);
    expect(names.toSorted(), 'every identifier-bearing declaration').toStrictEqual(bearing);
  });

  it.each(bearing)(
    'times foreign and fabricated identifiers alike for %s',
    { concurrent: false, timeout: 30_000 },
    async (name) => {
      const cell = table.find((candidate) => candidate.op === name);
      if (cell === undefined) throw new Error(`timing: missing recipe for ${name}`);
      const { foreign, fabricated } = await sample(cell);
      expect(foreign).toHaveLength(PAIRS);
      expect(fabricated).toHaveLength(PAIRS);
      const verdict = compare(foreign, fabricated);
      const printed = line(cell, PAIRS, verdict);
      console.log(printed);
      sampled.add(name);
      expect(verdict.within, printed).toBe(true);
    },
  );

  it('sampled every identifier-bearing operation', () => {
    expect([...sampled].toSorted()).toStrictEqual(bearing);
  });

  it('times a correction at another party of the same business like a fabricated id', async () => {
    // C80: the cross-business cell above never finds the row. Here it is found,
    // in mia's own business, and only her grant at another party turns it away.
    const { alpha, ada, mia, db } = w.h.world;
    await db.app.withBusiness(alpha, async (tx) => {
      await grantTo(tx, mia as Member, 'write', { kind: 'party', id: randomUUID() }, false, 'run');
    });
    const onA = await seedLiveCorrection(db.app, alpha, w.h.alphaTask.id, ada);
    const cell: Cell = {
      op: 'live_correction.read',
      operand: 'correctionId (in tenant, another party)',
      by: { kind: 'person', caller: mia },
      code: 'NOT_FOUND',
      foreign: () => ({ correctionId: onA.correctionId }),
      fabricated: () => ({ correctionId: randomUUID() }),
    };
    const { foreign, fabricated } = await sample(cell);
    const verdict = compare(foreign, fabricated);
    console.log(line(cell, PAIRS, verdict));
    expect(verdict.within).toBe(true);
  }, 120_000);

  it('times a colleague’s entry in inbox.mark_read like a fabricated id', async () => {
    // #4055: the cross-business cell never finds the row. Here it is found, in
    // the caller's own business, and only its recipient turns it away.
    const { alpha, ada, mia, db } = w.h.world;
    const theirs = await db.app.withBusiness(
      alpha,
      async (tx) =>
        await raiseInboxItem(tx, {
          recipientPersonId: mia.personId as string,
          subjectRecordId: w.h.alphaTask.id,
          reason: 'mention',
          fact: { kind: 'record', id: randomUUID() },
        }),
    );
    const cell: Cell = {
      op: 'inbox.mark_read',
      operand: 'itemIds (in tenant, a colleague’s)',
      by: { kind: 'person', caller: ada },
      code: 'ok',
      detail: { closed: 0 },
      foreign: () => ({ itemIds: [theirs] }),
      fabricated: () => ({ itemIds: [randomUUID()] }),
    };
    const { foreign, fabricated } = await sample(cell);
    const verdict = compare(foreign, fabricated);
    console.log(line(cell, PAIRS, verdict));
    expect(verdict.within, line(cell, PAIRS, verdict)).toBe(true);
  }, 120_000);

  it('flags an injected delay, so the comparison is not vacuous', async () => {
    // Synthetic first: the comparator on its own says within for one
    // distribution against itself and outside for the same one shifted.
    const base = Array.from({ length: PAIRS }, (_, i) => 5 + ((i * 7) % 11) / 10);
    expect(compare(base, base.toReversed()).within, 'equal').toBe(true);
    expect(
      compare(
        base,
        base.map((v) => v + INJECTED_MS),
      ).within,
      'shifted',
    ).toBe(false);

    // Then a real operation, the fabricated arm sent after a pause: the same
    // requests, the same code, and the comparator must now say OUTSIDE.
    const cell: Cell = {
      op: 'task.read',
      operand: 'recordId (fabricated arm delayed)',
      by: { kind: 'person', caller: w.h.world.ada },
      code: 'NOT_FOUND',
      foreign: () => ({ recordId: w.foreign.task.id }),
      fabricated: () => ({ recordId: randomUUID() }),
    };
    const baseline = await sample(cell);
    const delay = calibrationDelay(baseline);
    const { foreign, fabricated } = await sample(cell, delay);
    const verdict = compare(foreign, fabricated);
    console.log(`${line(cell, PAIRS, verdict)} injected=${String(delay)}ms`);
    expect(verdict.within, `a ${String(delay)} ms oracle must be flagged`).toBe(false);
  }, 120_000);
});
