// SPDX-License-Identifier: AGPL-3.0-only
//
// What a brand voice pack is made from, as one digest (#2739): the client, the questionnaire
// release, the submitted answers, and each ready reference file with its notes.
// `questionnaire.handoff` hands it out with the answers, the operator's package carries it, and
// `voice_pack.publish` works it out again from what the client holds then. An answer or a file
// changed in between gives another digest. Submitting the same answers again, or signing a
// fresh download, gives the same one: neither the submission's id nor a download is in it.

import { payloadDigest } from '../../../core-digest/src/index.ts';
import type { HandoffReference, VoiceAnswerView } from '../../../core-wire/src/index.ts';

/** Changes when what the digest covers does, so an old package never matches by accident. */
const FORM = 'ops-astro/voice-pack-source/v1';

export type FingerprintReference = Omit<HandoffReference, 'clientId' | 'status' | 'download'>;

export function packFingerprint(source: {
  readonly clientId: string;
  readonly version: string;
  readonly answers: Readonly<Record<string, VoiceAnswerView>>;
  readonly references: readonly FingerprintReference[];
}): string {
  return payloadDigest({
    form: FORM,
    clientId: source.clientId,
    version: source.version,
    answers: source.answers,
    references: source.references
      .map((reference) => ({
        referenceId: reference.referenceId,
        originalName: reference.originalName,
        type: reference.type,
        byteCount: reference.byteCount,
        digest: reference.digest,
        kind: reference.kind,
        direction: reference.direction,
        currentFit: reference.currentFit,
        likes: reference.likes,
        dislikes: reference.dislikes,
        desiredChanges: reference.desiredChanges,
      }))
      .toSorted((one, other) => (one.referenceId < other.referenceId ? -1 : 1)),
  });
}
