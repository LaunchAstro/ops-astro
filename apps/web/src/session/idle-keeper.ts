// SPDX-License-Identifier: AGPL-3.0-only
//
// When a renewable sign-in's tab renews, warns and ends. The server keeps the
// session while it is used and ends it 8 hours after the latest input the page
// reported (`docs/local/API.md`, "A renewable sign-in"); this keeper is the
// page's half:
//
// - **Input** (a key, the mouse) is noted here and reported to the server as
//   `inputSecondsAgo`, at most every 10 minutes while it goes on, and at once
//   while the warning shows. Reads and polls report nothing.
// - **The token** is renewed before it runs out, input or none; a renewal with
//   no input to report records nothing, so it never keeps an idle session.
// - **The warning** shows from 5 minutes before the idle end. Its button is
//   input; so is any key or mouse movement while it shows.
// - **The end** is the server's: at the idle end the keeper asks it first, so
//   input in another tab of the same sign-in keeps this one, and only a refusal
//   ends the tab's session. A server that does not answer ends nothing: the
//   keeper asks again in 30 seconds.
// - **A call refused as expired** (the token ran out while the tab slept, or
//   through a renewal outage) is handed here too: the keeper renews at once,
//   and the tab ends only if the renewal says the session ended.
// - **Which ending** it was is the keeper's to say, since the server refuses
//   a renewal alike for the idle end, a session ended elsewhere (another
//   device, a second-factor change, a password reset) and a replayed cookie.
//   A refusal is the idle end only from a minute before the idle end the
//   server last answered, and not when the call, made before that idle end,
//   reported input made before that minute: the server keeps a session for
//   such input, so its refusal then is an ending elsewhere. Past the idle end
//   the server ends the session before it records any input. Any other
//   refusal is an ordinary ending.
// - **Input older than the idle limit** is never reported (the server takes
//   none older): a tab woken a night later asks with none, and is answered.
//
// Times are the page's clock (`Date.now()`), the server's ends moved by its
// `Date` (`renewal-calls.ts`). The keeper holds one timer and one call at a
// time; it is the hook's (`use-renewal.tsx`) to start, feed and stop.

import type { WireRefusal } from '../operations/results.ts';
import type { Renewal } from './renewal-calls.ts';

export const MINUTE_MS = 60_000;
/** How often continuing input is reported. */
export const REPORT_EVERY_MS = 10 * MINUTE_MS;
/** The warning shows this long before the idle end. */
export const WARN_BEFORE_MS = 5 * MINUTE_MS;
/** The token is renewed this long before its end (the server rotates it within 15 minutes). */
export const RENEW_BEFORE_MS = 12 * MINUTE_MS;
/** A call that got no answer is made again after this long. */
export const RETRY_MS = 30_000;
/** After the server keeps a session past its idle end, it is asked again no sooner than this. */
const ASK_AGAIN_MS = MINUTE_MS;
/** The server judges the idle end by its own clock: a refusal this near it may be the idle end. */
const IDLE_EDGE_MS = MINUTE_MS;
/** The server's idle limit: it takes no input reported as older than this. */
const IDLE_LIMIT_MS = 8 * 60 * MINUTE_MS;

export interface KeeperHooks {
  /** One renewal call: with the seconds since the latest input to report, or none. */
  readonly renew: (inputSecondsAgo?: number) => Promise<Renewal>;
  /** The warning shows (with the idle end, page clock) or goes (null). */
  readonly onWarning: (idleEndsAtMs: number | null) => void;
  /** The server ended the session, `idle` when at its idle end. Called once; the keeper stops. */
  readonly onEnded: (refusal: WireRefusal, idle: boolean) => void;
}

export class IdleKeeper {
  readonly #hooks: KeeperHooks;
  #expiresAtMs = 0;
  #idleEndsAtMs = Number.POSITIVE_INFINITY;
  #inputAtMs: number | null = null;
  #reportedAtMs = Number.NEGATIVE_INFINITY;
  #askAfterMs = 0;
  #warning = false;
  #asking = false;
  #again = false;
  #stopped = false;
  #timer: ReturnType<typeof setTimeout> | undefined;

  constructor(hooks: KeeperHooks) {
    this.#hooks = hooks;
  }

  /** Begin by asking the server the session's ends (no input reported). */
  start(): void {
    void this.#ask();
  }

  stop(): void {
    this.#stopped = true;
    clearTimeout(this.#timer);
    if (this.#warning) this.#hooks.onWarning(null);
    this.#warning = false;
  }

  /** A call the server refused as expired: renew now; only the renewal's refusal ends the tab. */
  refused(): void {
    void this.#ask();
  }

  /** A key or the mouse: reported at once while the warning shows, else at most every 10 minutes. */
  input(): void {
    if (this.#stopped) return;
    const now = Date.now();
    this.#inputAtMs = now;
    if (this.#warning || now - this.#reportedAtMs >= REPORT_EVERY_MS) void this.#ask();
  }

  async #ask(): Promise<void> {
    if (this.#stopped) return;
    // One call at a time: input during a call is asked for once it is answered.
    if (this.#asking) {
      this.#again = true;
      return;
    }
    this.#asking = true;
    clearTimeout(this.#timer);
    const input = this.#inputAtMs;
    const askedAt = Date.now();
    const unreported =
      input !== null && input > this.#reportedAtMs && askedAt - input < IDLE_LIMIT_MS;
    const ago = unreported ? Math.max(0, Math.floor((askedAt - input) / 1000)) : undefined;
    const answer = await this.#hooks.renew(ago);
    this.#asking = false;
    if (this.#stopped) return;
    if (answer.answer === 'ended') {
      const edge = this.#idleEndsAtMs - IDLE_EDGE_MS;
      const kept = unreported && input < edge && askedAt < this.#idleEndsAtMs;
      const idle = !kept && Date.now() >= edge;
      this.stop();
      this.#hooks.onEnded(answer.refusal, idle);
      return;
    }
    if (answer.answer === 'unavailable') {
      this.#arm(Date.now() + RETRY_MS);
      return;
    }
    if (unreported) this.#reportedAtMs = input;
    this.#expiresAtMs = answer.expiresAtMs;
    this.#idleEndsAtMs = answer.idleEndsAtMs;
    // A server that keeps the session past the end this page expected is asked again a minute on.
    this.#askAfterMs = Date.now() + ASK_AGAIN_MS;
    this.#show(Date.now() >= this.#idleEndsAtMs - WARN_BEFORE_MS);
    if (this.#again) {
      this.#again = false;
      void this.#ask();
      return;
    }
    this.#schedule();
  }

  #show(warning: boolean): void {
    if (warning === this.#warning) return;
    this.#warning = warning;
    this.#hooks.onWarning(warning ? this.#idleEndsAtMs : null);
  }

  /** The next moment something is due: the token's renewal, the warning, the idle end. */
  #schedule(): void {
    const end = Math.max(this.#idleEndsAtMs, this.#askAfterMs);
    const due = [this.#expiresAtMs - RENEW_BEFORE_MS, end];
    if (!this.#warning) due.push(this.#idleEndsAtMs - WARN_BEFORE_MS);
    this.#arm(Math.min(...due));
  }

  #arm(atMs: number): void {
    clearTimeout(this.#timer);
    if (this.#stopped) return;
    // Timers run late in a sleeping tab; each tick looks at the clock, not at the timer.
    const wait = Math.min(Math.max(atMs - Date.now(), 0), 2 ** 31 - 1);
    this.#timer = setTimeout(() => {
      this.#tick();
    }, wait);
  }

  #tick(): void {
    if (this.#stopped) return;
    const now = Date.now();
    const renewing = now >= this.#expiresAtMs - RENEW_BEFORE_MS;
    const ending = now >= Math.max(this.#idleEndsAtMs, this.#askAfterMs);
    if (renewing || ending) {
      void this.#ask();
      return;
    }
    this.#show(now >= this.#idleEndsAtMs - WARN_BEFORE_MS);
    this.#schedule();
  }
}
