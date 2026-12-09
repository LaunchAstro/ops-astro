// SPDX-License-Identifier: AGPL-3.0-only
//
// The answers typed on this tab and not saved yet, kept in the tab's own storage by business,
// then client, then question, so a save that fails loses nothing the person typed. A save that
// lands removes its question's draft; signing out or moving to another business removes the
// lot (`forgetBusiness`). A stored value is checked before it is used: the storage is the
// tab's, not this code's.

import type { VoiceAnswer } from '../../../../../packages/core-records/src/voice/rules.ts';
import { isRecord, jsonSlot, voiceDraftKey } from '../../session/token.ts';

export type Drafts = Readonly<Record<string, VoiceAnswer>>;

const isText = (value: unknown): value is string => typeof value === 'string';

function isAnswer(value: unknown): value is VoiceAnswer {
  if (!isRecord(value)) return false;
  const { main, followup, note } = value;
  const mainKept = isText(main) || (Array.isArray(main) && main.every((each) => isText(each)));
  return mainKept && isText(followup) && isText(note);
}

export interface DraftStore {
  /** The client's drafts that read back as answers; any other entry is dropped. */
  readonly of: (clientId: string) => Drafts;
  readonly put: (clientId: string, code: string, answer: VoiceAnswer) => void;
  readonly drop: (clientId: string, code: string) => void;
}

export function draftStore(storage: Storage | null, businessKey: string): DraftStore {
  const slot = jsonSlot(storage, voiceDraftKey(businessKey), isRecord);
  const clientOf = (clientId: string): Record<string, unknown> => {
    const held = slot.read()?.[clientId];
    return isRecord(held) ? held : {};
  };
  const write = (clientId: string, drafts: Record<string, unknown>): void => {
    const { [clientId]: _left, ...others } = slot.read() ?? {};
    slot.write(Object.keys(drafts).length === 0 ? others : { ...others, [clientId]: drafts });
  };
  return {
    of: (clientId) =>
      Object.fromEntries(
        Object.entries(clientOf(clientId)).filter((entry): entry is [string, VoiceAnswer] =>
          isAnswer(entry[1]),
        ),
      ),
    put: (clientId, code, answer) => {
      write(clientId, { ...clientOf(clientId), [code]: answer });
    },
    drop: (clientId, code) => {
      const { [code]: _gone, ...rest } = clientOf(clientId);
      write(clientId, rest);
    },
  };
}
