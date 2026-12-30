// SPDX-License-Identifier: AGPL-3.0-only
//
// A conversation read in one tab of this browser, told to its others (#4057).
// The live stream says a mention closed, and says nothing of a plain read
// marker (C71), so without this a dot would stay in the other tabs until the
// next message. What is sent names no person, business or conversation: each
// tab asks its own list again, under its own sign-in.

const CHANNEL = 'ops-astro.conversation-read';
/** This tab, so it does not answer itself: it has refreshed already. */
const TAB = crypto.randomUUID();

const supported = (): boolean => typeof BroadcastChannel === 'function';

/** The reader moved their own marker here. */
export function sayRead(): void {
  if (!supported()) return;
  const channel = new BroadcastChannel(CHANNEL);
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a BroadcastChannel takes no origin: it is this one's alone
  channel.postMessage(TAB);
  channel.close();
}

/** Hear another tab's read; the answer stops listening. */
export function hearRead(onRead: () => void): () => void {
  if (!supported()) return () => {};
  const channel = new BroadcastChannel(CHANNEL);
  const heard = (event: MessageEvent<unknown>): void => {
    if (event.data !== TAB) onRead();
  };
  channel.addEventListener('message', heard);
  return () => {
    channel.removeEventListener('message', heard);
    channel.close();
  };
}
