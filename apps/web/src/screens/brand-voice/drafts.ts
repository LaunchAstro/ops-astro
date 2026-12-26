// SPDX-License-Identifier: AGPL-3.0-only
// Drafts belong to one session generation. Memory keeps the newest edit even when tab storage refuses it.
// A page a person left may still hear a save land, so a drop takes out only the answer that save
// carried, from the tab's copy as it stands now: a newer answer to the question stays (#3814).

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

const sameAnswer = (left: VoiceAnswer | undefined, right: VoiceAnswer): boolean =>
  left !== undefined &&
  left.followup === right.followup &&
  left.note === right.note &&
  JSON.stringify(left.main) === JSON.stringify(right.main);

/** The drafts without this question's, when it is still the `carried` answer. */
const without = (drafts: Drafts, code: string, carried: VoiceAnswer): Drafts =>
  sameAnswer(drafts[code], carried)
    ? Object.fromEntries(Object.entries(drafts).filter(([held]) => held !== code))
    : drafts;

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
  /** Takes out the draft a save has stored: `carried`, and no newer one. */
  readonly drop: (clientId: string, code: string, carried: VoiceAnswer) => void;
  readonly keptInTab: (clientId: string, code: string) => boolean;
  readonly current: () => boolean;
}

/** The answers the tab's storage holds for this session: what stands there now, and a write to it. */
function tabCopy(storage: Storage | null, businessKey: string, generation: number) {
  const key = voiceDraftKey(businessKey);
  const slot = jsonSlot(storage, key, isRecord);
  const clients = (): Record<string, unknown> => {
    const record = slot.read();
    return record?.['generation'] === generation && isRecord(record['clients'])
      ? record['clients']
      : {};
  };
  const inTab = (clientId: string): Drafts => {
    const held = clients()[clientId];
    return isRecord(held)
      ? Object.fromEntries(
          Object.entries(held).filter((entry): entry is [string, VoiceAnswer] =>
            isAnswer(entry[1]),
          ),
        )
      : {};
  };
  const store = (all: Record<string, unknown>): boolean =>
    verifiedJsonWrite(storage, key, {
      ...sharedEntries(slot.read() ?? {}),
      generation,
      clients: { ...clients(), ...all },
    });
  return { inTab, store };
}

export function draftStore(storage: Storage | null, businessKey: string): DraftStore {
  const generation = sessionGeneration();
  const current = () => generation === sessionGeneration();
  const { inTab, store } = tabCopy(storage, businessKey, generation);
  const memory = new Map<string, Drafts>();
  const kept = new Map<string, ReadonlySet<string>>();
  /** What the tab still holds where it refused a newer answer: older than that one, so gone with it. */
  const behind = new Map<string, VoiceAnswer>();
  const of = (clientId: string): Drafts =>
    current() ? (memory.get(clientId) ?? inTab(clientId)) : {};
  const write = (clientId: string, drafts: Drafts): void => {
    if (!current()) return;
    memory.set(clientId, drafts);
    const stored = store(Object.fromEntries(memory));
    kept.set(clientId, new Set(stored ? Object.keys(drafts) : []));
  };
  return {
    current,
    of,
    put: (clientId, code, answer) => {
      if (!current()) return;
      write(clientId, { ...of(clientId), [code]: answer });
      const left = inTab(clientId)[code];
      if (left === undefined || sameAnswer(left, answer)) behind.delete(`${clientId} ${code}`);
      else behind.set(`${clientId} ${code}`, left);
    },
    drop: (clientId, code, carried) => {
      if (!current()) return;
      const mine = memory.get(clientId);
      if (mine !== undefined) memory.set(clientId, without(mine, code, carried));
      const older = behind.get(`${clientId} ${code}`) ?? carried;
      store({ [clientId]: without(without(inTab(clientId), code, carried), code, older) });
      behind.delete(`${clientId} ${code}`);
    },
    keptInTab: (clientId, code) =>
      current() && (kept.get(clientId)?.has(code) ?? of(clientId)[code] !== undefined),
  };
}
