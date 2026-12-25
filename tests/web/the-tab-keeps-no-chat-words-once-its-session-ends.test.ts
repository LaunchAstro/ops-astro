// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
//
// The Team screen's outbox keeps a send's words in the tab's storage under the
// sign-in that wrote them, so a reload shows them again. When the session
// ends, they go with it: with the screen open or closed, and an answer that
// lands after the end writes nothing back. An idle end keeps the same
// person's words for their next session, as it keeps brand voice answers.

import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { ChatOutbox, type Entry } from '../../apps/web/src/screens/team/outbox.ts';
import {
  chatUnsentKey,
  grantKeyOf,
  SessionStore,
  type Session,
} from '../../apps/web/src/session/token.ts';

const MIA: Session = {
  portal: null,
  businessKey: 'alpha',
  email: 'mia@alpha.local',
  sessionId: 's1',
};

function memory(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    clear: () => values.clear(),
    key: (index) => [...values.keys()][index] ?? null,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => void values.set(key, value),
    removeItem: (key) => void values.delete(key),
  };
}

const entry = (): Entry => ({
  id: randomUUID(),
  kind: 'direct',
  to: 'p-bo',
  body: 'Words that did not go',
  state: 'sending',
});

/** A signed-in tab with one send that had no answer, its screen mounted. */
function withUnsent() {
  const storage = memory();
  const sessions = new SessionStore(storage);
  sessions.set(MIA);
  const outbox = ChatOutbox.for(grantKeyOf(MIA), storage);
  const unmount = outbox.mount();
  const one = entry();
  outbox.sending(one);
  outbox.answered(one.id, 'unanswered');
  expect(storage.getItem(chatUnsentKey), 'setup: the words are kept').toContain(one.body);
  return { storage, sessions, outbox, unmount, one };
}

it('a reload of the same sign-in shows the kept words', () => {
  const { storage, unmount } = withUnsent();
  unmount();
  const again = ChatOutbox.for(grantKeyOf(MIA), storage);
  expect(again.snapshot().map((one) => one.body)).toEqual(['Words that did not go']);
});

it('a sign-out with the screen closed leaves no words', () => {
  const { storage, sessions, unmount } = withUnsent();
  unmount();
  sessions.clear();
  expect(storage.getItem(chatUnsentKey)).toBeNull();
});

it('a sign-out with the screen open leaves no words, and a late answer writes none back', () => {
  const { storage, sessions, outbox, one } = withUnsent();
  sessions.clear();
  expect(storage.getItem(chatUnsentKey)).toBeNull();
  outbox.answered(one.id, 'refused');
  expect(storage.getItem(chatUnsentKey)).toBeNull();
});

it('an idle end keeps the same person’s words for their next session', () => {
  const { storage, sessions, unmount } = withUnsent();
  unmount();
  sessions.clear({ businessKey: MIA.businessKey, email: MIA.email });
  sessions.set(MIA);
  const next = ChatOutbox.for(grantKeyOf(MIA), storage);
  expect(next.snapshot().map((one) => one.body)).toEqual(['Words that did not go']);
});
