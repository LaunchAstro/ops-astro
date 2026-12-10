// SPDX-License-Identifier: AGPL-3.0-only
//
// Website drafts share the existing session-cleared questionnaire storage, in their own
// client/version entry. Each draft retains its operation id so a lost reply can be retried.

import type { VoiceAnswer } from '../../../../../packages/core-records/src/voice/rules.ts';
import { isRecord, jsonSlot, voiceDraftKey } from '../../session/token.ts';

export interface PendingAnswer {
  readonly answer: VoiceAnswer;
  readonly operationId: string;
}

function pending(value: unknown): value is PendingAnswer {
  if (!isRecord(value) || typeof value['operationId'] !== 'string') return false;
  const answer = value['answer'];
  if (!isRecord(answer)) return false;
  const main = answer['main'];
  return (
    (typeof main === 'string' ||
      (Array.isArray(main) && main.every((v) => typeof v === 'string'))) &&
    typeof answer['followup'] === 'string' &&
    typeof answer['note'] === 'string'
  );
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
    return new Map(
      isRecord(held)
        ? Object.entries(held).filter((entry): entry is [string, PendingAnswer] =>
            pending(entry[1]),
          )
        : [],
    );
  };
  const write = (values: ReadonlyMap<string, PendingAnswer>): void => {
    const { [key]: _gone, ...rest } = slot.read() ?? {};
    slot.write(values.size === 0 ? rest : { ...rest, [key]: Object.fromEntries(values) });
  };
  return { read, write };
}
