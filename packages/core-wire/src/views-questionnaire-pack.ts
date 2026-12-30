// SPDX-License-Identifier: AGPL-3.0-only
//
// What `voice_pack.get` answers (#4205): where a client's brand voice pack stands, and the
// latest one published with its thirteen parts and sixteen samples; and, to the client's own
// login, its review of that pack as saved (#2740).

import type { VoiceReview } from '../../core-records/src/index.ts';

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
  /** 0 for the first pack, 1 to 3 for a refined one. */
  readonly round: number;
  readonly publishedAt: string;
  /** Each part's Markdown by its name (`VOICE_PACK_PARTS`). */
  readonly parts: Readonly<Record<string, string>>;
  readonly samples: readonly VoicePackSampleView[];
}

export interface VoicePackGetResult {
  readonly ok: true;
  readonly clientId: string;
  readonly standing: 'not_submitted' | 'awaiting_preparation' | 'ready_for_review';
  /** Null until one is published. */
  readonly pack: VoicePackView | null;
  /** The client's review of `pack`, to its own login alone; null to a teammate or without a pack. */
  readonly packReview: VoiceReview | null;
}
