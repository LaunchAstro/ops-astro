// SPDX-License-Identifier: AGPL-3.0-only
//
// This tab's own place in its history, for the app strip's Back and Forward
// (MP-2-5). The browser says neither whether there is a page ahead nor where
// the tab is, so each entry the application pushes carries its position, and
// the furthest position is kept for the tab. A new navigation from the middle
// drops the pages ahead, as the browser does, so Forward is disabled then.

const TOP = 'ops-astro.history-top';

/** The parts of the browser window this reads and writes. */
export interface HistoryWindow {
  readonly history: History;
  readonly sessionStorage: Storage;
}

const positionOf = (state: unknown): number | null => {
  const at = (state as { readonly at?: unknown } | null)?.at;
  return typeof at === 'number' && Number.isInteger(at) && at >= 0 ? at : null;
};

const ownerOf = (state: unknown): string | null => {
  const owner = (state as { readonly owner?: unknown } | null)?.owner;
  return typeof owner === 'string' ? owner : null;
};

/** Per-screen query and fragment choices never carry across a change of reader. */
const bareAddress = (address: string): string => address.split(/[?#]/u)[0] ?? address;
const withoutHash = (address: string): string => address.split('#')[0] ?? address;

export class TabHistory {
  #at: number;
  #top: number;
  readonly #window: HistoryWindow;
  #owner: string | null;
  #address = '';

  constructor(window: HistoryWindow, owner?: string) {
    this.#window = window;
    this.#owner = owner ?? null;
    const held = positionOf(window.history.state);
    this.#at = held ?? 0;
    // An entry with no position is a new one a document navigation made, the
    // tab's newest: nothing is ahead of it, whatever an earlier page kept.
    this.#top = held === null ? this.#at : Math.max(this.#at, this.#readTop() ?? this.#at);
    if (held !== null) return;
    window.history.replaceState(this.#state(), '');
    this.#writeTop();
  }

  get canBack(): boolean {
    return this.#at > 0;
  }

  get canForward(): boolean {
    return this.#at < this.#top;
  }

  /** A new page: pushed after this one, and every page ahead is gone. */
  push(address: string, owner?: string): void {
    const next = this.#destination(address, owner);
    this.#at += 1;
    this.#top = this.#at;
    this.#window.history.pushState(this.#state(), '', next);
    this.#writeTop();
  }

  /** The same page under its corrected address: no new entry. */
  replace(address: string, owner?: string): void {
    const next = this.#destination(address, owner);
    this.#window.history.replaceState(this.#state(), '', next);
  }

  /**
   * Read before drawing an arrival. Untagged initial links belong to the current reader;
   * untagged history steps do not. A fresh fragment on the same selected page keeps it.
   */
  arrive(address: string, owner: string, initial = false): string {
    const tag = ownerOf(this.#window.history.state);
    const fragment =
      this.#owner === owner &&
      address !== this.#address &&
      withoutHash(address) === withoutHash(this.#address);
    const admitted = tag === owner || (tag === null && (initial || fragment));
    const next = admitted ? address : bareAddress(address);
    this.#owner = owner;
    this.#address = next;
    if (tag !== owner || next !== address) this.replace(next, owner);
    return next;
  }

  #destination(address: string, owner: string | undefined): string {
    const changed = owner !== undefined && this.#owner !== null && this.#owner !== owner;
    if (owner !== undefined) this.#owner = owner;
    this.#address = changed ? bareAddress(address) : address;
    return this.#address;
  }

  #state(): { readonly at: number; readonly owner?: string } {
    return this.#owner === null ? { at: this.#at } : { at: this.#at, owner: this.#owner };
  }

  /** The browser moved within the tab's history; `state` is the entry it landed on. */
  moved(state: unknown): void {
    this.#at = positionOf(state) ?? 0;
    this.#top = Math.max(this.#top, this.#at);
  }

  #readTop(): number | null {
    try {
      const value = Number(this.#window.sessionStorage.getItem(TOP));
      return Number.isInteger(value) && value >= 0 ? value : null;
    } catch {
      return null;
    }
  }

  #writeTop(): void {
    try {
      this.#window.sessionStorage.setItem(TOP, String(this.#top));
    } catch {
      // Blocked site data: the position still holds for this page's life.
    }
  }
}
