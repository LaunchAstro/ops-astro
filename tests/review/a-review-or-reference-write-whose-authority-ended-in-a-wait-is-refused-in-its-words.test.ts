// SPDX-License-Identifier: AGPL-3.0-only
//
// Each review and reference write asks its authority once more after its last lock wait. A
// person whose grant ended meanwhile is told no live grant covers it; an agent is told either
// that its delegation ended, or that what the delegation draws on was narrowed. The words are
// the ones the first check uses. This holds every such place to them, and shows that only an
// agent's delegation is asked about. No database: a stub answers each statement with one row,
// and the two authority reads as the case says.

import { describe, expect, it, vi } from 'vitest';
import {
  withMediaStore,
  type CommandContext,
} from '../../packages/core-commands/src/commands/context.ts';
import { abandonUpload } from '../../packages/core-commands/src/commands/media-commands.ts';
import { referenceAgentRows } from '../../packages/core-commands/src/commands/reference-agent.ts';
import { withReferenceAgentProvider } from '../../packages/core-commands/src/commands/reference-runtime.ts';
import { decideReview } from '../../packages/core-commands/src/commands/review-decide.ts';
import { decideChange } from '../../packages/core-commands/src/commands/review-change.ts';
import { PIN_COMMENT, pinComment } from '../../packages/core-commands/src/commands/review-pin.ts';
import {
  askReviewCapture,
  askReviewCaptureAs,
} from '../../packages/core-commands/src/commands/review-commands.ts';
import { referenceJudge } from '../../packages/core-commands/src/commands/reference-authority.ts';
import { replayReferenceUpload } from '../../packages/core-commands/src/commands/reference-replay.ts';
import type { ObjectTransfers, TenantQuery } from '../../packages/core-records/src/index.ts';
import { context, delegation, ID, ROW, stub } from './command-stub.ts';

const PIN = {
  command: 'review.pin_comment',
  operationId: ID,
  revisionId: ID,
  width: 1480,
  selector: [
    {
      type: 'FragmentSelector',
      conformsTo: 'http://www.w3.org/TR/media-frags/',
      value: 'xywh=1,1,10,10',
    },
  ],
  body: 'Move this heading',
  audience: 'internal',
};

/** A store that aborts whatever it is asked to. */
const STORE = { partBytes: 1, abort: () => Promise.resolve(true) } as unknown as ObjectTransfers;

type Write = (tx: TenantQuery) => Promise<unknown>;

const BY_A_PERSON: readonly (readonly [string, Write])[] = [
  [
    'a capture asked',
    async (tx) =>
      await askReviewCapture(tx, context, { command: 'review.capture', revisionId: ID } as never),
  ],
  ['a pin', async (tx) => await pinComment(tx, context, PIN as never)],
  [
    'an approval',
    async (tx) =>
      await decideReview(tx, context, {
        command: 'review.decide',
        reviewId: ID,
        response: 'approve',
        digest: ROW['digest'],
      } as never),
  ],
  [
    'a decision on a change request',
    async (tx) =>
      await decideChange(tx, context, {
        command: 'review.decide_change',
        changeRequestId: ID,
        decision: 'approve',
      } as never),
  ],
  [
    'a media upload abandoned',
    async (tx) =>
      await withMediaStore(
        STORE,
        async () =>
          await abandonUpload(tx, context, {
            command: 'media.upload_abandon',
            assetId: ID,
          } as never),
      ),
  ],
  ['a reference upload', async (tx) => await referenceJudge(tx, context)(ID)],
  [
    'a reference upload sent again',
    async (tx) =>
      await replayReferenceUpload(
        tx,
        context.session,
        { detail: { referenceId: ID } } as never,
        'reference.upload_start',
      ),
  ],
];

const BY_AN_AGENT: readonly (readonly [string, Write])[] = [
  [
    'a capture asked',
    async (tx) =>
      await askReviewCaptureAs(
        tx,
        {
          covering: {
            subjects: [{ kind: 'person', id: ID }],
            collection: 'review',
            action: 'write',
          },
          writer: { actorId: ID, personId: ID, delegationId: ID },
        },
        { command: 'review.capture', revisionId: ID } as never,
      ),
  ],
  [
    'a pin',
    async (tx) =>
      await PIN_COMMENT.serve(
        tx,
        { session: context.session, declaration: context.declaration, request: PIN },
        {},
        delegation,
      ),
  ],
  [
    'a list of references',
    async (tx) => {
      const [listed] = referenceAgentRows((row) => row);
      const call = { session: context.session, declaration: context.declaration, request: {} };
      return await withReferenceAgentProvider(
        'local',
        async () => await listed?.[1].serve(tx, call as never, {}, delegation, ID),
      );
    },
  ],
];

/** A write's refusal, however it hands it back, or `null` when it stood. */
function refusalOf(answer: unknown): unknown {
  if (typeof answer !== 'object' || answer === null) return null;
  const refusal = 'refusal' in answer ? answer.refusal : answer;
  return typeof refusal === 'object' && refusal !== null && 'code' in refusal ? refusal : null;
}

const ENDED = {
  code: 'SCOPE_NOT_GRANTED',
  fixes: ['no live grant covers it', 'ask a holder who may delegate'],
};
const NARROWED = {
  code: 'DELEGATION_NARROWED',
  fixes: ['the authority this delegation draws on was revoked or narrowed; ask for it again'],
};
const NOT_LIVE = {
  code: 'DELEGATION_NOT_LIVE',
  fixes: ['ask the authorising person for a current delegation'],
};

describe('a write whose authority ended while it waited', () => {
  it.each(BY_A_PERSON)('%s by a person is refused for the grant alone', async (_name, write) => {
    const ended = stub({ grant: false, delegation: false });
    expect(refusalOf(await write(ended.tx))).toMatchObject(ENDED);
    expect(ended.asked).toStrictEqual({ delegation: 0, grant: 1 });

    const stands = stub({ grant: true, delegation: false });
    expect(refusalOf(await write(stands.tx))).toBeNull();
    expect(stands.asked).toStrictEqual({ delegation: 0, grant: 1 });
  });

  it.each(BY_AN_AGENT)(
    '%s by an agent is refused for its delegation first, then its grant',
    async (_name, write) => {
      const gone = stub({ grant: true, delegation: false });
      expect(refusalOf(await write(gone.tx))).toMatchObject(NOT_LIVE);
      expect(gone.asked).toStrictEqual({ delegation: 1, grant: 0 });

      const narrowed = stub({ grant: false, delegation: true });
      expect(refusalOf(await write(narrowed.tx))).toMatchObject(NARROWED);
      expect(narrowed.asked).toStrictEqual({ delegation: 1, grant: 1 });

      const stands = stub({ grant: true, delegation: true });
      expect(refusalOf(await write(stands.tx))).toBeNull();
    },
  );

  it('a reference upload asks the envelope last, and only while its grant stands', async () => {
    const standsNow = vi.fn(async () => {});
    const asked = { ...context, standsNow } as unknown as CommandContext;
    await referenceJudge(stub({ grant: false, delegation: false }).tx, asked)(ID);
    expect(standsNow).not.toHaveBeenCalled();
    await referenceJudge(stub({ grant: true, delegation: false }).tx, asked)(ID);
    expect(standsNow).toHaveBeenCalledTimes(1);
  });
});
