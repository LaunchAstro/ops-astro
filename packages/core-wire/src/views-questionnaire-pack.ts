// SPDX-License-Identifier: AGPL-3.0-only
//
// What `voice_pack.get` answers (#4205): where a client's brand voice pack stands, and the
// latest one published with its thirteen parts and sixteen samples; and, to the client's own
// login, its review of that pack as saved (#2740).

import type {
  VoicePackStanding,
  VoiceReview,
  VoiceRoundReview,
} from '../../core-records/src/index.ts';

export interface VoicePackSampleView {
  readonly id: string;
  readonly job: string;
  readonly channel: string;
  readonly audience: string;
  readonly text: string;
  readonly why: string;
}

export interface VoicePackView {
  readonly packId: string;
  readonly version: string;
  /** 0 for the first pack, then one more for each that followed. */
  readonly round: number;
  readonly publishedAt: string;
  /** Each part's Markdown by its name (`VOICE_PACK_PARTS`). */
  readonly parts: Readonly<Record<string, string>>;
  readonly samples: readonly VoicePackSampleView[];
}

export interface VoicePackGetResult {
  readonly ok: true;
  readonly clientId: string;
  readonly standing: VoicePackStanding;
  /** How many refined rounds the client may still ask for. */
  readonly refinementsLeft: number;
  /** A finished pack's portrait, Markdown, or null until the team writes one (#4210). */
  readonly portrait: string | null;
  /** Null until one is published. */
  readonly pack: VoicePackView | null;
  /** The client's review of `pack`, to its own login alone; null to a teammate or without a pack. */
  readonly packReview: VoiceReview | null;
}

/** What `voice_pack.feedback` answers (#4209): every round and its review, the latest first. */
export interface VoicePackFeedbackResult {
  readonly ok: true;
  readonly clientId: string;
  readonly rounds: readonly VoiceRoundReview[];
}

/** One part of an edited voice pack page beside the latest round's, each as Docs draws it. */
export interface VoicePackChange {
  readonly part: string;
  readonly title: string;
  readonly before: string;
  readonly after: string;
}

/** What `voice_pack.page` answers (#4234): what publishing the page would change. */
export interface VoicePackPageResult {
  readonly ok: true;
  readonly clientId: string;
  readonly pageId: string;
  /** What `voice_pack.publish_page` sends as `expectedVersion`. */
  readonly version: number;
  /** The client's latest pack, which the changes are held against; sent with the publish. */
  readonly packId: string;
  /** The round it would become. */
  readonly round: number;
  /** Whether the review is finished, so that nothing can be published. */
  readonly finished: boolean;
  readonly changes: readonly VoicePackChange[];
}
