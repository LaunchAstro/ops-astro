// SPDX-License-Identifier: AGPL-3.0-only
//
// Accepted source labels belong to this browser's session, client and release. They survive
// section navigation and reload, but apply only while the accepted answer is unchanged.

import type {
  VoiceAnswer,
  VoiceAnswers,
} from '../../../../../packages/core-records/src/voice/rules.ts';
import { isRecord, jsonSlot, voiceDraftKey } from '../../session/token.ts';
import type { WebsiteOffer } from './model.ts';

interface AcceptedSource {
  readonly answer: string;
  readonly from: WebsiteOffer['from'];
}
function isAcceptedSource(value: unknown): value is AcceptedSource {
  return (
    isRecord(value) &&
    typeof value['answer'] === 'string' &&
    Array.isArray(value['from']) &&
    value['from'].length > 0 &&
    value['from'].every((source) => source === 'brand_voice' || source === 'website')
  );
}
const signature = (answer: VoiceAnswer): string =>
  JSON.stringify([answer.main, answer.followup, answer.note]);

export function websiteSources(
  storage: Storage | null,
  business: string,
  grantKey: string,
  clientId: string,
  version: string,
) {
  const slot = jsonSlot(storage, voiceDraftKey(business), isRecord);
  const key = `website-sources/${JSON.stringify([grantKey, clientId, version])}`;
  const read = (): Readonly<Record<string, AcceptedSource>> => {
    const value = slot.read()?.[key];
    return Object.fromEntries(
      isRecord(value)
        ? Object.entries(value).filter((entry): entry is [string, AcceptedSource] =>
            isAcceptedSource(entry[1]),
          )
        : [],
    );
  };
  let values = read();
  const change = (code: string, answer: VoiceAnswer, from?: WebsiteOffer['from']) => {
    const { [code]: _gone, ...others } = values;
    values =
      from === undefined ? others : { ...others, [code]: { answer: signature(answer), from } };
    slot.write({ ...slot.read(), [key]: values });
    return values;
  };
  return { read, change };
}

export function matchingSources(
  accepted: Readonly<Record<string, AcceptedSource>>,
  answers: VoiceAnswers,
): Readonly<Record<string, WebsiteOffer['from']>> {
  return Object.fromEntries(
    Object.entries(accepted).flatMap(([code, source]) => {
      const answer = answers[code];
      return answer === undefined || signature(answer) !== source.answer
        ? []
        : [[code, source.from]];
    }),
  );
}
