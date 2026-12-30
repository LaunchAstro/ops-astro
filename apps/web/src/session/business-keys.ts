// SPDX-License-Identifier: AGPL-3.0-only
//
// What the tab keeps for one business, apart from the session itself: its
// confirmed settings, dock, layout and brand voice drafts. A switch or a
// sign-out removes them (`token.ts`); an idle end carries the same person's
// drafts and notes to the next session. Moved from `token.ts`, which re-exports the keys.
import { isRecord, jsonSlot, type StorageLike } from './storage-slot.ts';

/** `/settings`' last confirmed write, per business: sign-out removes it, so no next person inherits it. */
export const settingsCacheKey = (businessKey: string): string =>
  `ops-astro.settings.${businessKey}`;

/** Where the dock keeps its open set, per business. A switch or sign-out removes it. */
export const dockKey = (businessKey: string): string => `ops-astro.dock.${businessKey}`;

/** The tab's copy of the person's rail and dock sizes, per business. A switch or sign-out removes it. */
export const layoutKey = (businessKey: string): string => `ops-astro.layout.${businessKey}`;

/** Brand voice answers typed in this tab and not yet saved, per client, for one business. */
export const voiceDraftKey = (businessKey: string): string =>
  `ops-astro.voice-drafts.${businessKey}`;

/** Reference notes typed in this tab and not yet saved, per client, for one business. */
export const referenceDraftKey = (businessKey: string): string =>
  `ops-astro.reference-drafts.${businessKey}`;

/**
 * Team chat's unsent words, one slot for the tab, kept under the sign-in that wrote them
 * (`screens/team/outbox.ts`): its `owner` is that sign-in's grant key, business first.
 */
export const chatUnsentKey = 'ops-astro.chat-unsent';

const unsentSlot = (storage: StorageLike | null) => jsonSlot(storage, chatUnsentKey, isRecord);

/** What the tab keeps for one business: its confirmed settings, dock, layout, drafts and unsent chat. */
export function forgetBusiness(storage: StorageLike | null, businessKey: string): void {
  for (const key of [settingsCacheKey, dockKey, layoutKey, voiceDraftKey, referenceDraftKey]) {
    jsonSlot(storage, key(businessKey), isRecord).remove();
  }
  const owner = unsentSlot(storage).read()?.['owner'];
  if (typeof owner === 'string' && owner.startsWith(`${businessKey}:`))
    unsentSlot(storage).remove();
}

/**
 * An idle end keeps the same person's unsent chat words, as it keeps brand voice: the outbox's
 * owner moves from the ending session's grant key to the next one's. Anyone else's go.
 */
function carryUnsent(
  storage: StorageLike | null,
  kept: { readonly businessKey: string; readonly email: string },
  from: number,
  to: number,
): void {
  const slot = unsentSlot(storage);
  const record = slot.read();
  if (record === null || record === undefined) return;
  const person = `${kept.businessKey}:${kept.email}:`;
  if (record['owner'] === `${person}${String(from)}`)
    slot.write({ ...record, owner: `${person}${String(to)}` });
  else slot.remove();
}

/**
 * An idle end keeps the same person's unsaved reference notes (#4009). Each is kept under the
 * sign-in that typed it (`references/use-notes.ts`: its grant key, then the client and the file),
 * so the ending sign-in's move to the next one's name. Anyone else's, and older ones, go.
 */
function carryReferenceNotes(
  storage: StorageLike | null,
  kept: { readonly businessKey: string; readonly email: string },
  from: number,
  to: number,
): void {
  const slot = jsonSlot(storage, referenceDraftKey(kept.businessKey), isRecord);
  const record = slot.read();
  if (record === null) return;
  const person = `${kept.businessKey}:${kept.email}:`;
  const ending = `${person}${String(from)}:`;
  const next = Object.entries(record)
    .filter(([name]) => name.startsWith(ending))
    .map(([name, note]) => [`${person}${String(to)}:${name.slice(ending.length)}`, note] as const);
  if (next.length === 0) slot.remove();
  else slot.write(Object.fromEntries(next));
}

/** Another person signs in over this one, with no sign-out between: their unsaved notes go. */
export function dropReferenceNotes(storage: StorageLike | null, businessKey: string): void {
  jsonSlot(storage, referenceDraftKey(businessKey), isRecord).remove();
}

/**
 * An idle end keeps the brand voice answers for the same person: they were
 * written under the generation that has just ended (`drafts.ts`), so they move
 * to the new one, or the next sign-in would find them stale. Only answers of
 * the ending generation move; older ones stay stale. A request still in flight
 * from the ended session holds the old generation and still writes nothing.
 */
function carryDrafts(
  storage: StorageLike | null,
  businessKey: string,
  from: number,
  to: number,
): void {
  const slot = jsonSlot(storage, voiceDraftKey(businessKey), isRecord);
  const record = slot.read();
  if (record?.['generation'] === from) slot.write({ ...record, generation: to });
}

/** An idle end carries what the same person had not saved: brand voice, notes and chat words. */
export function carryKept(
  storage: StorageLike | null,
  kept: { readonly businessKey: string; readonly email: string },
  from: number,
  to: number,
): void {
  carryDrafts(storage, kept.businessKey, from, to);
  carryReferenceNotes(storage, kept, from, to);
  carryUnsent(storage, kept, from, to);
}
