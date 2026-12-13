// SPDX-License-Identifier: AGPL-3.0-only
//
// The tab's session store across a renewable sign-in's idle end: the brand
// voice answers typed and not saved stay in the tab for the same person in the
// same business, and come back to their next sign-in there. Another person's
// sign-in in that business, the same person in another business, a sign-out,
// or any other ending removes them, as before.

import { describe, expect, it } from 'vitest';
import { draftStore } from '../../apps/web/src/screens/brand-voice/drafts.ts';
import { SessionStore, voiceDraftKey, type Session } from '../../apps/web/src/session/token.ts';

/** The tab's storage, as `sessionStorage` is: a string map. */
function tabStorage(): Storage {
  const held = new Map<string, string>();
  return {
    get length() {
      return held.size;
    },
    clear: () => {
      held.clear();
    },
    getItem: (key) => held.get(key) ?? null,
    key: (index) => [...held.keys()][index] ?? null,
    removeItem: (key) => {
      held.delete(key);
    },
    setItem: (key, value) => {
      held.set(key, value);
    },
  };
}

const MIA: Session = {
  businessKey: 'alpha',
  email: 'mia@alpha.local',
  sessionId: '0123456789abcdef0123456789abcdef',
  portal: null,
  renewable: true,
};
const ANSWER = { main: 'voice-draft-canary', followup: '', note: '' };

/** Mia signed in, an answer typed and not saved, then her session ended as `code` says. */
function endedWithADraft(idle: boolean, code = 'AUTH_SESSION_EXPIRED') {
  const storage = tabStorage();
  const sessions = new SessionStore(storage);
  sessions.set(MIA);
  draftStore(storage, 'alpha').put('client-1', 'Q1', ANSWER);
  sessions.end({ address: '/projects/', businessKey: 'alpha', code, ...(idle ? { idle } : {}) });
  return { storage, sessions };
}

const typed = (storage: Storage, business = 'alpha') =>
  draftStore(storage, business).of('client-1')['Q1']?.main;

describe('an idle end keeps the brand voice drafts for the same person only', () => {
  it('the same person signing in again in the same business finds the answer', () => {
    const { storage, sessions } = endedWithADraft(true);
    expect(typed(storage)).toBe('voice-draft-canary');
    sessions.set({ ...MIA, sessionId: 'fedcba9876543210fedcba9876543210' });
    expect(typed(storage)).toBe('voice-draft-canary');
  });

  it('another person signing in to that business never finds it', () => {
    const { storage, sessions } = endedWithADraft(true);
    sessions.set({ ...MIA, email: 'noah@alpha.local' });
    expect(storage.getItem(voiceDraftKey('alpha'))).toBeNull();
  });

  it('the same person signing in to another business leaves none behind', () => {
    const { storage, sessions } = endedWithADraft(true);
    sessions.set({ ...MIA, businessKey: 'bravo' });
    expect(storage.getItem(voiceDraftKey('alpha'))).toBeNull();
  });

  it('a sign-out from the sign-in page after the idle end removes it', () => {
    const { storage, sessions } = endedWithADraft(true);
    sessions.clear();
    expect(storage.getItem(voiceDraftKey('alpha'))).toBeNull();
  });

  it('any other ending removes it at once, as before', () => {
    const { storage } = endedWithADraft(false, 'AUTH_ACCESS_ENDED');
    expect(storage.getItem(voiceDraftKey('alpha'))).toBeNull();
  });
});

describe('an idle end brings back only the session it ended', () => {
  it('an answer left from an earlier session is not brought back by the idle end', () => {
    const storage = tabStorage();
    const sessions = new SessionStore(storage);
    sessions.set(MIA);
    draftStore(storage, 'alpha').put('client-1', 'Q1', ANSWER);
    sessions.clear();
    storage.setItem(
      voiceDraftKey('alpha'),
      JSON.stringify({ generation: -1, clients: { 'client-1': { Q1: ANSWER } } }),
    );
    sessions.set(MIA);
    sessions.end({
      address: '/projects/',
      businessKey: 'alpha',
      code: 'AUTH_SESSION_EXPIRED',
      idle: true,
    });
    sessions.set(MIA);
    expect(typed(storage)).toBeUndefined();
  });
});
