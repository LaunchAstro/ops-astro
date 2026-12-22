// SPDX-License-Identifier: AGPL-3.0-only
import { act } from 'react';
import { App } from '../../apps/web/src/App.tsx';
import { SessionStore } from '../../apps/web/src/session/token.ts';
import { DIRECT, GROUP, server } from '../surfaces/team-chat-stand-in.ts';

export function directory(away = false, name = 'Ana Bell') {
  const availability = away ? { state: 'away', reason: 'Lunch' } : null;
  return Response.json({
    ok: true,
    you: 'p-me',
    people: [
      { personId: 'p-me', name, availability },
      { personId: 'p-bo', name: 'Bo Reyes', availability: null },
      { personId: 'p-cy', name: 'Cy Tran', availability: null },
    ],
  });
}

export function denied() {
  return Response.json(
    { refused: true, code: 'SCOPE_NOT_GRANTED', names: [], fixes: [] },
    { status: 403 },
  );
}

function delayed() {
  let finish: ((answer: Response) => void) | undefined;
  const waiting = new Promise<Response>((resolve) => {
    finish = resolve;
  });
  return {
    waiting,
    release: async (answer: Response) => {
      await act(async () => {
        finish?.(answer);
        await waiting;
      });
    },
  };
}

function rooms() {
  const { chats } = server();
  const group = chats[GROUP];
  if (!group) throw new Error('Missing group fixture');
  // Opening an already read thread must not move a marker. The dock opens the unread DM.
  group.view['lastRead'] = group.view['lastMessageAt'];
  group.view['unread'] = 0;
  return chats;
}

type Payload = Record<string, unknown>;

function history(
  chats: ReturnType<typeof rooms>,
  counts: { direct: number; group: number },
  body: Payload,
) {
  const id = String(body['conversationId']);
  const chat = chats[id];
  if (!chat) return Promise.resolve(denied());
  if (id === DIRECT) counts.direct++;
  if (id === GROUP) counts.group++;
  const { lastRead } = chat.view;
  return Promise.resolve(
    Response.json({ ok: true, conversationId: id, lastRead, messages: chat.messages }),
  );
}

export function operations(name = 'Ana Bell') {
  const chats = rooms();
  const next = delayed();
  const counts = { directory: 0, lists: 0, direct: 0, group: 0 };
  const saves: Payload[] = [];
  const writes: { path: string; body: Payload }[] = [];
  const pending = new Promise<Response>(() => {});
  const state = { refuseSave: false, refuseDirectory: false, saved: false };
  let holding = false;
  const fetch: typeof globalThis.fetch = (url, init) => {
    const path = String(url).slice('/api/b/alpha'.length);
    const body = JSON.parse(String(init?.body ?? '{}')) as Payload;
    if (path === '/account/availability') {
      saves.push(body);
      if (state.refuseSave) return Promise.resolve(denied());
      state.saved = true;
      holding = true;
      return Promise.resolve(Response.json({ ok: true }));
    }
    if (path === '/team/list') {
      counts.directory++;
      if (state.refuseDirectory) return Promise.resolve(denied());
      if (holding) {
        holding = false;
        return next.waiting;
      }
      return Promise.resolve(directory(state.saved, name));
    }
    if (path === '/chat/conversations') {
      counts.lists++;
      const conversations = Object.values(chats).map((row) => row.view);
      return Promise.resolve(Response.json({ ok: true, conversations }));
    }
    if (path === '/chat/messages') {
      return history(chats, counts, body);
    }
    if (path.startsWith('/chat/')) writes.push({ path, body });
    return pending;
  };
  return { fetch, counts, saves, writes, state, release: next.release };
}

export function tab(storage: Storage, email = 'ana@example.test') {
  const sessions = new SessionStore(storage);
  sessions.set({ email, businessKey: 'alpha', portal: null });
  return (fetch: typeof globalThis.fetch, room = GROUP, suffix = '') => (
    <App
      key={email}
      path={`/chat?conversation=${room}${suffix}`}
      navigate={() => {}}
      sessions={sessions}
      storage={storage}
      gotrueUrl="https://identity.invalid"
      apiOrigin=""
      fetch={fetch}
    />
  );
}
