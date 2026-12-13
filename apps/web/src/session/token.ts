// SPDX-License-Identifier: AGPL-3.0-only
//
// The signed-in session: a business, an email, and where they are kept.
//
// **No token**: the credential is the `HttpOnly` cookie the API set (S0-6c).
// What the page shows and routes by is kept in `sessionStorage`, never
// `localStorage`, so a reload keeps the person signed in (checklist B5).
//
// The storage is an interface rather than the global. That is what lets a test
// drive the whole session without a browser, and it means this module is a
// plain `.ts` file with no DOM in it.
//
// **Where a person was when the session ended is kept here too.** A refused
// session ends and is asked for again, and asking again is only usable if the
// address survives it. Same lifetime, same rule: `sessionStorage`, never
// `localStorage`, gone when the tab is. Storage access is `storage-slot.ts`,
// re-exported so every importer reads it from here as before.
import type { SessionPortal } from '../../../../packages/core-wire/src/index.ts';
import { isRecord, jsonSlot, type JsonSlot, type StorageLike } from './storage-slot.ts';
import { keepFor, settleKept, type KeptFor } from './kept-drafts.ts';

export { isRecord, jsonSlot, tabStorage } from './storage-slot.ts';
export type { JsonSlot, StorageLike } from './storage-slot.ts';

export interface Session {
  /** `alpha` or `bravo`. It becomes the path prefix, never a body field. */
  readonly businessKey: string;
  readonly email: string;
  /** The id the API gave this tab's sign-in, sent on every call; absent, refused. */
  readonly sessionId?: string;
  /** The sign-in's face (`session.portal`): null for a teammate, else the client's portal. A
   * session kept without it predates the mark and is dropped at load: its person signs in again. */
  readonly portal: SessionPortal | null;
  /** The API set a renewable cookie (`renewal.ts`): the tab renews it while it is used. */
  readonly renewable?: true;
}

const KEY = 'ops-astro.session';

/** Exact timer custody belongs to this tab's admitted owner, and ends on departure. */
export const taskTimerKey = 'ops-astro.task-timer';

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

/**
 * How many times a session has ended or its owner departed in this tab.
 *
 * A request can be answered after the session that sent it has gone. What it
 * would leave in the tab must then be left out, or it outlives the sign-out
 * that removed it. A caller notes the generation before the request and writes
 * only if it has not moved. It is the tab's, not one store's, because the tab
 * is what the leftover would outlive. So it is kept in the tab's storage and
 * carries on after a reload rather than starting again at nought: a key made
 * from it (`grantKeyOf`) names the same session before and after a reload.
 */
let endings = 0;
export const sessionGeneration = (): number => endings;

/** Where the tab keeps its session generation. */
const ENDINGS_KEY = 'ops-astro.session-endings';

const isCount = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 0;

/**
 * How many times this tab's owner has changed: a session ended, or a sign-in
 * to another business or as another person replaced the one held. An answer
 * tagged under an earlier owner is that owner's alone (`data/owned.ts`).
 */
let owners = 0;
export const tabOwnerGeneration = (): number => owners;

/** Where to go back to once the person has signed in again. */
const RETURN_KEY = 'ops-astro.return-to';

/** Every business this sign-in has held in the tab, so sign-out reaches each one's copies. */
const HELD_KEY = 'ops-astro.held-businesses';

/**
 * Each entry of the held list is read on its own, as a session's business key
 * is (`isSession`): any string is one, nothing else is, and an entry of
 * another shape is skipped, never the whole list. An entry serves only to
 * remove the tab's copies under their fixed prefixes, and the business a
 * sign-in ends in is cleared whatever the list holds.
 */
const businessesIn = (value: unknown[]): string[] =>
  value.filter((each): each is string => typeof each === 'string');

/** What the tab keeps for one business: its confirmed settings, dock, layout and answer drafts. */
function forgetBusiness(storage: StorageLike | null, businessKey: string): void {
  for (const key of [settingsCacheKey, dockKey, layoutKey, voiceDraftKey]) {
    jsonSlot(storage, key(businessKey), isRecord).remove();
  }
}

/**
 * An idle end keeps the brand voice answers for the same person: they were
 * written under the generation that has just ended (`drafts.ts`), so they move
 * to the new one, or the next sign-in would find them stale. Only answers of
 * the ending generation move; older ones stay stale. A request still in flight
 * from the ended session holds the old generation and still writes nothing.
 */
function carryDrafts(storage: StorageLike | null, businessKey: string, from: number): void {
  const slot = jsonSlot(storage, voiceDraftKey(businessKey), isRecord);
  const record = slot.read();
  if (record?.['generation'] === from) slot.write({ ...record, generation: endings });
}

/**
 * The grant key the read projections are keyed on.
 *
 * Business, person and session generation: a projection survives no change
 * of reader, tenancy or session.
 */
export function grantKeyOf(session: Session | null): string {
  return session === null
    ? 'anonymous'
    : `${session.businessKey}:${session.email}:${String(endings)}`;
}

/**
 * What was interrupted: the address the person was on, the business that
 * address meant, and the server's word for why they are being asked again.
 *
 * The code is carried rather than translated (`AUTH_SESSION_EXPIRED`,
 * `AUTH_UNKNOWN_LOGIN`, `docs/local/WEB.md`): the server's own word is kept, so
 * a client never claims more, or less, than the server said.
 *
 * **The business is part of the address, even though it is not in it.** A task
 * key is business-local, so an address remembered without its business may
 * resolve to somebody else's task. The business is not a credential: it is the
 * word in the URL prefix and the word printed in the top bar.
 */
export interface Interruption {
  readonly address: string;
  readonly businessKey: string;
  readonly code: string;
  /** A renewable sign-in's idle end, whose drafts the tab kept (`kept-drafts.ts`). */
  readonly idle?: true;
}

export class SessionStore {
  readonly #storage: StorageLike | null;
  readonly #kept: JsonSlot<Session>;
  readonly #returnTo: JsonSlot<Interruption>;
  readonly #held: JsonSlot<unknown[]>;
  readonly #endings: JsonSlot<number>;
  #session: Session | null = null;
  #interruption: Interruption | null = null;

  constructor(storage: StorageLike | null) {
    this.#storage = storage;
    this.#kept = jsonSlot(storage, KEY, isSession);
    this.#returnTo = jsonSlot(storage, RETURN_KEY, isInterruption);
    this.#held = jsonSlot(storage, HELD_KEY, Array.isArray);
    this.#endings = jsonSlot(storage, ENDINGS_KEY, isCount);
    // It never goes back: a later generation already in memory stands.
    endings = Math.max(endings, this.#endings.read() ?? 0);
    // A session kept before the cookie (S0-6c) also held its bearer: only the
    // fields a session has now are taken, and written back over the old copy.
    // One kept without the face's mark (`portal`) is dropped, never read as a teammate's.
    const kept = this.#kept.read();
    this.#session = kept === null ? null : cookieEra(kept);
    if (this.#session === null) this.#kept.remove();
    else this.#kept.write(this.#session);
    this.#interruption = this.#returnTo.read();
  }

  get session(): Session | null {
    return this.#session;
  }

  /** The interruption still waiting to be answered, if there is one. */
  get interruption(): Interruption | null {
    return this.#interruption;
  }

  /**
   * The session has ended: drop it, and remember where the person was.
   *
   * Only the first call of a burst records anything. Two reads in flight are
   * refused separately and both report it, and the second must not overwrite
   * the remembered address with the sign-in screen it is already on.
   */
  end(interruption: Interruption): void {
    const ending = this.#session;
    if (ending === null) return;
    this.clear(interruption.idle === true ? ending : undefined);
    this.#interruption = interruption;
    // A storage that refuses leaves the tab working; it lands on the board.
    this.#returnTo.write(interruption);
  }

  /** Read the interruption and spend it. Signing in answers it exactly once. */
  takeInterruption(): Interruption | null {
    const held = this.#interruption;
    this.#forgetInterruption();
    return held;
  }

  set(session: Session): void {
    // Held in memory first, so a storage that refuses cannot take the sign-in
    // with it; the reload will ask again.
    const leaving = this.#session;
    // A switch keeps the sign-in: what the tab holds for the business it
    // leaves goes now, settings included (#888), and the business is listed
    // so a sign-out after a reload still reaches an answer that lands late.
    if (leaving !== null && leaving.businessKey !== session.businessKey) {
      forgetBusiness(this.#storage, leaving.businessKey);
    }
    if (leaving?.businessKey !== session.businessKey || leaving.email !== session.email) {
      if (leaving !== null) {
        endings += 1;
        this.#endings.write(endings);
      }
      owners += 1;
      jsonSlot(this.#storage, taskTimerKey, isRecord).remove();
    }
    const dropped = settleKept(this.#storage, session);
    if (dropped !== null) forgetBusiness(this.#storage, dropped);
    const held = businessesIn(this.#held.read() ?? []);
    if (!held.includes(session.businessKey)) this.#held.write([...held, session.businessKey]);
    this.#session = session;
    this.#kept.write(session);
  }

  /** The session goes; `keeping`, an idle end's person, keeps their drafts in its business. */
  clear(keeping?: KeptFor): void {
    const ending = this.#session;
    const endingGeneration = endings;
    endings += 1;
    this.#endings.write(endings);
    owners += 1;
    jsonSlot(this.#storage, taskTimerKey, isRecord).remove();
    this.#session = null;
    this.#forgetInterruption();
    this.#kept.remove();
    const held = new Set(businessesIn(this.#held.read() ?? []));
    if (ending !== null) held.add(ending.businessKey);
    const dropped = settleKept(this.#storage, keeping ?? null);
    if (dropped !== null) held.add(dropped);
    held.delete(keeping?.businessKey ?? '');
    for (const businessKey of held) forgetBusiness(this.#storage, businessKey);
    this.#held.remove();
    if (keeping !== undefined) {
      keepFor(this.#storage, keeping);
      carryDrafts(this.#storage, keeping.businessKey, endingGeneration);
    }
  }

  #forgetInterruption(): void {
    this.#interruption = null;
    this.#returnTo.remove();
  }
}

function isInterruption(value: unknown): value is Interruption {
  if (!isRecord(value)) return false;
  const body = value;
  // An address is a path this application owns, never something a page could
  // be sent to from outside: a stored value naming another origin is not one
  // of ours and is dropped rather than navigated to.
  return (
    typeof body['address'] === 'string' &&
    body['address'].startsWith('/') &&
    !body['address'].startsWith('//') &&
    typeof body['businessKey'] === 'string' &&
    typeof body['code'] === 'string' &&
    (body['idle'] === undefined || body['idle'] === true)
  );
}

function isSession(value: unknown): value is Session {
  if (!isRecord(value)) return false;
  const body = value;
  return (
    typeof body['businessKey'] === 'string' &&
    typeof body['email'] === 'string' &&
    (body['sessionId'] === undefined || typeof body['sessionId'] === 'string') &&
    (body['portal'] === null || isPortal(body['portal'])) &&
    (body['renewable'] === undefined || body['renewable'] === true)
  );
}

/** A client's portal as `session.portal` answers it: its one client by id and name, or none. */
export function isPortal(value: unknown): value is SessionPortal {
  if (!isRecord(value)) return false;
  const client = value['client'];
  return (
    client === null ||
    (isRecord(client) && typeof client['id'] === 'string' && typeof client['name'] === 'string')
  );
}

/** A kept session with nothing but the fields a session has. */
function cookieEra({ businessKey, email, sessionId, portal, renewable }: Session): Session {
  const face =
    portal === null || portal.client === null
      ? portal
      : { client: { id: portal.client.id, name: portal.client.name } };
  const kept = { businessKey, email, portal: face, ...(renewable === true ? { renewable } : {}) };
  return sessionId === undefined ? kept : { ...kept, sessionId };
}
