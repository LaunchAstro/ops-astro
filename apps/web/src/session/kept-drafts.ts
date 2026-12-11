// SPDX-License-Identifier: AGPL-3.0-only
//
// The drafts an idle end leaves in the tab. A renewable sign-in that ends
// after 8 hours with no input keeps the person's unsaved drafts (the task
// draft, the brand voice answers) in the tab, for that person in that business
// only: the owner is written here as the session ends. The next sign-in as the
// same person in the same business finds them again; any other sign-in, a
// sign-out or any other ending removes them, as before. The owner is the
// business and the email the tab signed in with, which the password grant
// proved; it is not a credential, and it lives in the tab's own storage.

import { isRecord, jsonSlot, type StorageLike } from './storage-slot.ts';

const KEPT_KEY = 'ops-astro.kept-for';

export interface KeptFor {
  readonly businessKey: string;
  readonly email: string;
}

const isKeptFor = (value: unknown): value is KeptFor =>
  isRecord(value) && typeof value['businessKey'] === 'string' && typeof value['email'] === 'string';

const slot = (storage: StorageLike | null) => jsonSlot(storage, KEPT_KEY, isKeptFor);

/** The person whose drafts an idle end kept, or null. */
export function keptFor(storage: StorageLike | null): KeptFor | null {
  return slot(storage).read();
}

/** The owner a kept draft key names (`business:email`), or null. */
export function keptDraftOwner(storage: StorageLike | null): string | null {
  const kept = keptFor(storage);
  return kept === null ? null : `${kept.businessKey}:${kept.email}`;
}

/** An idle end keeps this person's drafts. */
export function keepFor(storage: StorageLike | null, owner: KeptFor): void {
  slot(storage).write({ businessKey: owner.businessKey, email: owner.email });
}

/**
 * A sign-in, a sign-out or another ending settles the kept drafts: the owner
 * is forgotten, and the business it kept is returned when the drafts there are
 * not this sign-in's, so the caller removes them.
 */
export function settleKept(storage: StorageLike | null, next: KeptFor | null): string | null {
  const kept = keptFor(storage);
  slot(storage).remove();
  if (kept === null) return null;
  const same = next !== null && next.businessKey === kept.businessKey && next.email === kept.email;
  return same ? null : kept.businessKey;
}
