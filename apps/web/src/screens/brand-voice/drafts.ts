// SPDX-License-Identifier: AGPL-3.0-only
// Drafts belong to one session generation. Memory keeps the newest edit even when tab storage refuses it.

import type { VoiceAnswer } from '../../../../../packages/core-records/src/voice/rules.ts';
import { isRecord, jsonSlot, sessionGeneration, voiceDraftKey } from '../../session/token.ts';
import { verifiedJsonWrite } from '../../session/storage-slot.ts';

export type Drafts = Readonly<Record<string, VoiceAnswer>>;
const isText = (value: unknown): value is string => typeof value === 'string';
function isAnswer(value: unknown): value is VoiceAnswer {
  if (!isRecord(value)) return false;
  const { main, followup, note } = value;
  return (
    (isText(main) || (Array.isArray(main) && main.every((each) => isText(each)))) &&
    isText(followup) &&
    isText(note)
  );
}

/** Remove legacy client answer maps, preserving the other screens' namespaced entries. */
function sharedEntries(record: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(record).filter(
      ([name, value]) =>
        name.includes('/') ||
        !isRecord(value) ||
        Object.keys(value).length === 0 ||
        !Object.values(value).every((answer) => isAnswer(answer)),
    ),
  );
}

export interface DraftStore {
  readonly of: (clientId: string) => Drafts;
  readonly put: (clientId: string, code: string, answer: VoiceAnswer) => void;
  readonly drop: (clientId: string, code: string) => void;
  readonly keptInTab: (clientId: string, code: string) => boolean;
  readonly current: () => boolean;
}

export function draftStore(storage: Storage | null, businessKey: string): DraftStore {
  const generation = sessionGeneration();
  const current = () => generation === sessionGeneration();
  const key = voiceDraftKey(businessKey);
  const slot = jsonSlot(storage, key, isRecord);
  const memory = new Map<string, Drafts>();
  const kept = new Map<string, ReadonlySet<string>>();
  const clients = (): Record<string, unknown> => {
    const record = slot.read();
    return record?.['generation'] === generation && isRecord(record['clients'])
      ? record['clients']
      : {};
  };
  const of = (clientId: string): Drafts => {
    if (!current()) return {};
    const local = memory.get(clientId);
    if (local !== undefined) return local;
    const held = clients()[clientId];
    return isRecord(held)
      ? Object.fromEntries(
          Object.entries(held).filter((entry): entry is [string, VoiceAnswer] =>
            isAnswer(entry[1]),
          ),
        )
      : {};
  };
  const write = (clientId: string, drafts: Drafts): void => {
    if (!current()) return;
    memory.set(clientId, drafts);
    const all = { ...clients(), ...Object.fromEntries(memory) };
    const stored = verifiedJsonWrite(storage, key, {
      ...sharedEntries(slot.read() ?? {}),
      generation,
      clients: all,
    });
    kept.set(clientId, new Set(stored ? Object.keys(drafts) : []));
  };
  return {
    current,
    of,
    put: (clientId, code, answer) => write(clientId, { ...of(clientId), [code]: answer }),
    drop: (clientId, code) => {
      const { [code]: _gone, ...rest } = of(clientId);
      write(clientId, rest);
    },
    keptInTab: (clientId, code) =>
      current() && (kept.get(clientId)?.has(code) ?? of(clientId)[code] !== undefined),
  };
}
