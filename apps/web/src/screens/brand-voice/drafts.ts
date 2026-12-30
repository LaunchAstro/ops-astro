// SPDX-License-Identifier: AGPL-3.0-only
// Drafts belong to one session generation. Memory keeps the newest edit even when tab storage refuses it.
// A page a person left may still hear a save land, so a drop takes out only the answer that save
// carried, from the tab's copy as it stands now: a newer answer to the question stays (#3814).
// Beside each draft stands what it was typed over (`over`), so somebody else's later answer is told
// from the one it began with, in this visit or the next (#3986).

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
  /** Holds an answer, and with `over` the saved ones that are no news to it. */
  readonly put: (
    clientId: string,
    code: string,
    answer: VoiceAnswer,
    over?: readonly VoiceAnswer[],
  ) => void;
  /** What a held answer was typed over; empty when nobody noted it. */
  readonly over: (clientId: string, code: string) => readonly VoiceAnswer[];
  readonly setOver: (clientId: string, code: string, over: readonly VoiceAnswer[]) => void;
  /** Takes out the draft a save has stored: `carried`, and no newer one. */
  readonly drop: (clientId: string, code: string, carried: VoiceAnswer) => void;
  readonly keptInTab: (clientId: string, code: string) => boolean;
  readonly current: () => boolean;
}

type Overs = Readonly<Record<string, readonly VoiceAnswer[]>>;

/** The answers the tab's storage holds for this session: what stands there now, and a write to it. */
function tabCopy(storage: Storage | null, businessKey: string, generation: number) {
  const key = voiceDraftKey(businessKey);
  const slot = jsonSlot(storage, key, isRecord);
  const entry = (name: 'clients' | 'over'): Record<string, unknown> => {
    const record = slot.read();
    const held = record?.['generation'] === generation ? record[name] : undefined;
    return isRecord(held) ? held : {};
  };
  const clients = (): Record<string, unknown> => entry('clients');
  const inTab = (clientId: string): Drafts => {
    const held = clients()[clientId];
    return isRecord(held)
      ? Object.fromEntries(
          Object.entries(held).filter((each): each is [string, VoiceAnswer] => isAnswer(each[1])),
        )
      : {};
  };
  const store = (all: Record<string, unknown>): boolean =>
    verifiedJsonWrite(storage, key, {
      ...sharedEntries(slot.read() ?? {}),
      generation,
      clients: { ...clients(), ...all },
      over: entry('over'),
    });
  const oversInTab = (clientId: string): Overs => {
    const held = entry('over')[clientId];
    return isRecord(held)
      ? Object.fromEntries(
          Object.entries(held).filter(
            (each): each is [string, readonly VoiceAnswer[]] =>
              Array.isArray(each[1]) && each[1].every((one) => isAnswer(one)),
          ),
        )
      : {};
  };
  /** Notes what one held answer was typed over; without `over`, takes the note out. */
  const noteOver = (clientId: string, code: string, over?: readonly VoiceAnswer[]): void => {
    const { [code]: gone, ...rest } = oversInTab(clientId);
    if (over === undefined && gone === undefined) return;
    verifiedJsonWrite(storage, key, {
      ...sharedEntries(slot.read() ?? {}),
      generation,
      clients: clients(),
      over: { ...entry('over'), [clientId]: over === undefined ? rest : { ...rest, [code]: over } },
    });
  };
  return { inTab, store, oversInTab, noteOver };
}

export function draftStore(storage: Storage | null, businessKey: string): DraftStore {
  const generation = sessionGeneration();
  const current = () => generation === sessionGeneration();
  const { inTab, store, oversInTab, noteOver } = tabCopy(storage, businessKey, generation);
  const memory = new Map<string, Drafts>();
  const kept = new Map<string, ReadonlySet<string>>();
  /** What the tab still holds where it refused a newer answer: older than that one, so gone with it. */
  const behind = new Map<string, VoiceAnswer>();
  const of = (clientId: string): Drafts =>
    current() ? (memory.get(clientId) ?? inTab(clientId)) : {};
  const overs = new Map<string, readonly VoiceAnswer[]>();
  const setOver = (clientId: string, code: string, over: readonly VoiceAnswer[]): void => {
    if (!current()) return;
    overs.set(`${clientId} ${code}`, over);
    noteOver(clientId, code, over);
  };
  const write = (clientId: string, drafts: Drafts): void => {
    if (!current()) return;
    memory.set(clientId, drafts);
    const stored = store(Object.fromEntries(memory));
    kept.set(clientId, new Set(stored ? Object.keys(drafts) : []));
  };
  return {
    current,
    of,
    over: (clientId, code) =>
      overs.get(`${clientId} ${code}`) ?? (current() ? (oversInTab(clientId)[code] ?? []) : []),
    setOver,
    put: (clientId, code, answer, over) => {
      if (!current()) return;
      write(clientId, { ...of(clientId), [code]: answer });
      if (over !== undefined) setOver(clientId, code, over);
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
      if (memory.get(clientId)?.[code] === undefined) overs.delete(`${clientId} ${code}`);
      if (inTab(clientId)[code] === undefined) noteOver(clientId, code);
    },
    keptInTab: (clientId, code) =>
      current() && (kept.get(clientId)?.has(code) ?? of(clientId)[code] !== undefined),
  };
}
