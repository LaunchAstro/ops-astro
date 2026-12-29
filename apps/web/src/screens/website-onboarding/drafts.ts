// SPDX-License-Identifier: AGPL-3.0-only
//
// Website drafts share the existing session-cleared questionnaire storage, in their own
// client/version entry. Each draft retains its operation id so a lost reply can be retried, and
// what it was typed over, so somebody else's later answer is told from the one it began with.

import type { VoiceAnswer } from '../../../../../packages/core-records/src/voice/rules.ts';
import { isRecord, jsonSlot, voiceDraftKey } from '../../session/token.ts';

export interface PendingAnswer {
  readonly answer: VoiceAnswer;
  readonly operationId: string;
  /** The saved answer it was typed over, and each answer this page has sent for it since. */
  readonly over: readonly VoiceAnswer[];
}

/** A question nobody has answered. */
export const NO_ANSWER: VoiceAnswer = { main: '', followup: '', note: '' };

function isAnswer(answer: unknown): answer is VoiceAnswer {
  if (!isRecord(answer)) return false;
  const main = answer['main'];
  return (
    (typeof main === 'string' ||
      (Array.isArray(main) && main.every((v) => typeof v === 'string'))) &&
    typeof answer['followup'] === 'string' &&
    typeof answer['note'] === 'string'
  );
}

/** A kept draft, or null. One that does not say what it was typed over counts as over nothing. */
function pending(value: unknown): PendingAnswer | null {
  if (!isRecord(value)) return null;
  const { answer, operationId, over } = value;
  if (typeof operationId !== 'string' || !isAnswer(answer)) return null;
  const known = Array.isArray(over) && over.length > 0 && over.every((each) => isAnswer(each));
  return { answer, operationId, over: known ? over : [NO_ANSWER] };
}

export function websiteDrafts(
  storage: Storage | null,
  business: string,
  grantKey: string,
  clientId: string,
  version: string,
) {
  const slot = jsonSlot(storage, voiceDraftKey(business), isRecord);
  const key = `website/${JSON.stringify([grantKey, clientId, version])}`;
  const read = (): Map<string, PendingAnswer> => {
    const held = slot.read()?.[key];
    const kept = new Map<string, PendingAnswer>();
    for (const [code, value] of Object.entries(isRecord(held) ? held : {})) {
      const one = pending(value);
      if (one !== null) kept.set(code, one);
    }
    return kept;
  };
  const write = (values: ReadonlyMap<string, PendingAnswer>): void => {
    const { [key]: _gone, ...rest } = slot.read() ?? {};
    slot.write(values.size === 0 ? rest : { ...rest, [key]: Object.fromEntries(values) });
  };
  return { read, write };
}
