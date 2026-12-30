// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
//
// A reference note typed and not saved, across the end of the sign-in that typed it (#4009). After
// an idle end the same person finds it on the file at their next sign-in there, "Not saved" and
// sent only when they press Retry. Any other sign-in, a sign-out or any other ending removes it.

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ReferenceNotes } from '../../apps/web/src/screens/brand-voice/references/notes.tsx';
import {
  useReferenceNotes,
  type NoteOptions,
} from '../../apps/web/src/screens/brand-voice/references/use-notes.ts';
import {
  SessionStore,
  grantKeyOf,
  referenceDraftKey,
  type Session,
} from '../../apps/web/src/session/token.ts';
import { mount, settle } from '../surfaces/mount.tsx';

const MIA: Session = {
  businessKey: 'alpha',
  email: 'mia@alpha.local',
  sessionId: '0123456789abcdef0123456789abcdef',
  portal: null,
  renewable: true,
};
const NOAH: Session = { ...MIA, email: 'noah@alpha.local' };
const EMPTY: ReferenceNotes = {
  kind: '',
  direction: '',
  currentFit: '',
  likes: '',
  dislikes: '',
  desiredChanges: '',
};
const save = vi.fn<NoteOptions['save']>();
let ids = 0;

function Note(props: NoteOptions) {
  const { notes, status, edit, retry } = useReferenceNotes(props);
  return (
    <>
      <textarea value={notes.likes} onChange={(event) => edit('likes', event.target.value)} />
      <p>{status}</p>
      <button onClick={retry}>Retry</button>
    </>
  );
}

/** One client's file as the References page opens it for whoever is signed in. */
const file = async (sessions: SessionStore, clientId = 'client-1') => {
  const session = sessions.session!;
  const page = await mount(
    <Note
      referenceId="ref-a"
      ownerKey={`${grantKeyOf(session)}:${clientId}`}
      storage={sessionStorage}
      storageKey={referenceDraftKey(session.businessKey)}
      notes={EMPTY}
      enabled
      newOperationId={() => `intent-${++ids}`}
      save={save}
    />,
  );
  return { page, likes: () => (page.find('textarea') as HTMLTextAreaElement).value };
};

/** Mia signed in, with a note typed and its save not yet due. */
async function typed() {
  const sessions = new SessionStore(sessionStorage);
  sessions.set(MIA);
  const { page } = await file(sessions);
  await page.type('textarea', 'note-canary');
  const end = async (idle: boolean, code = 'AUTH_SESSION_EXPIRED') => {
    sessions.end({ address: '/', businessKey: 'alpha', code, ...(idle ? { idle } : {}) });
    await page.unmount();
  };
  return { sessions, page, end };
}
/** What the tab holds of the first business's unsaved notes. */
const kept = (): string => sessionStorage.getItem(referenceDraftKey('alpha')) ?? '';

beforeEach(() => {
  ids = 0;
  save.mockReset().mockResolvedValue({ ok: true, value: {} });
});
afterEach(() => sessionStorage.clear());

it('the same person finds the note after an idle end, not saved, and Retry sends it once', async () => {
  const { sessions, end } = await typed();
  await end(true);
  sessions.set({ ...MIA, sessionId: 'fedcba9876543210fedcba9876543210' });
  const { page, likes } = await file(sessions);
  expect(likes()).toBe('note-canary');
  expect(page.text()).toContain('Not saved');
  expect(save).not.toHaveBeenCalled();
  await page.click('button');
  await settle();
  expect(save.mock.calls).toEqual([['likes', 'note-canary', 'intent-1']]);
  expect(kept()).not.toContain('note-canary');
});

it('the note comes back through two idle ends, and to its own client alone', async () => {
  const { sessions, end } = await typed();
  await end(true);
  sessions.set(MIA);
  sessions.end({ address: '/', businessKey: 'alpha', code: 'AUTH_SESSION_EXPIRED', idle: true });
  sessions.set(MIA);
  expect((await file(sessions)).likes()).toBe('note-canary');
  expect((await file(sessions, 'client-2')).likes()).toBe('');
});

it.each([
  { who: 'another person in that business', next: NOAH },
  { who: 'the same person in another business', next: { ...MIA, businessKey: 'bravo' } },
])('after an idle end, $who removes it', async ({ next }) => {
  const { sessions, end } = await typed();
  await end(true);
  sessions.set(next);
  expect(kept()).not.toContain('note-canary');
});

it.each([
  { who: 'another person in that business', next: NOAH },
  { who: 'the same person in another business', next: { ...MIA, businessKey: 'bravo' } },
])('$who signing in with no sign-out between removes it', async ({ next }) => {
  const { sessions } = await typed();
  sessions.set(next);
  expect(kept()).not.toContain('note-canary');
  sessions.set(MIA);
  expect((await file(sessions)).likes()).toBe('');
});

it('a sign-out, before or after the idle end, removes it', async () => {
  const first = await typed();
  first.sessions.clear();
  expect(kept()).not.toContain('note-canary');
  const second = await typed();
  await second.end(true);
  second.sessions.clear();
  expect(kept()).not.toContain('note-canary');
});

it('any other ending removes it at once', async () => {
  const { end } = await typed();
  await end(false, 'AUTH_ACCESS_ENDED');
  expect(kept()).not.toContain('note-canary');
});

it('a note left by an older sign-in is not brought back by the idle end', () => {
  const sessions = new SessionStore(sessionStorage);
  sessions.set(MIA);
  sessionStorage.setItem(
    referenceDraftKey('alpha'),
    JSON.stringify({
      'alpha:mia@alpha.local:-1:client-1:ref-a': {
        likes: { value: 'note-canary', operationId: 'intent-0', failed: true, ready: false },
      },
    }),
  );
  sessions.end({ address: '/', businessKey: 'alpha', code: 'AUTH_SESSION_EXPIRED', idle: true });
  expect(kept()).not.toContain('note-canary');
});
