// SPDX-License-Identifier: AGPL-3.0-only
//
// What the worker keeps between passes on a task (`worker.ts`): a pickup asked
// for and not yet answered, and work picked up and not yet seen observed.

/** Work this worker picked up and has not yet seen observed: what a later pass resumes. */
export interface Held {
  readonly lease: { readonly leaseId: unknown; readonly fence: unknown };
  readonly attemptId: string;
  readonly credential: string;
  /** When its lease is next kept alive (`keep-alive.ts`). */
  readonly beatAt: number;
  /** Set once the provider dropped this attempt: only its hand-back is sent again, and replays. */
  readonly drop?: {
    readonly cause: 'provider_unavailable' | 'connection_lost';
    readonly operationId: string;
  };
  /** Set once the plan's lease went back for review: the hand-back is asked again under it. */
  readonly review?: { readonly operationId: string };
  /** Set once the provider answered (`commentId`, the comment): only what is left is sent again. */
  readonly effected?: { readonly link: Link; readonly commentId?: string };
}

export type Link = { readonly receiptLink?: string };

/** A pickup asked for and not yet answered: asked again under its identity, it replays. */
export interface Asked {
  readonly reservationId: unknown;
  readonly operationId: string;
}
