// SPDX-License-Identifier: AGPL-3.0-only

import { act } from 'react';
import { Root } from '../../apps/web/src/root.tsx';
import { PANELS } from '../../apps/web/src/panels.ts';
import { SessionStore } from '../../apps/web/src/session/token.ts';
import { mount, type Mounted } from '../surfaces/mount.tsx';
import { settle } from './mp-2-1-support.tsx';
import { signInStandIn, sessionIdFor } from './sign-in-stand-in.ts';

export interface PageRead {
  readonly business: string;
  readonly page: string;
}

function pageReply(business: string, pageId: string): Response {
  return Response.json({
    ok: true,
    document: {
      id: pageId,
      folderId: 'folder',
      title: `Page ${pageId}`,
      body: `# ${business} ${pageId}`,
      version: 1,
      updatedAt: '2026-12-01T00:00:00.000Z',
    },
  });
}

function docsReply(
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  reads: PageRead[],
  expired: () => boolean,
): Response {
  const at = String(input);
  if (expired() && at.endsWith('/docs/tree'))
    return Response.json(
      { refused: true, code: 'AUTH_SESSION_EXPIRED', names: [], fixes: [] },
      { status: 401 },
    );
  if (at.startsWith('http://identity.invalid/token'))
    return Response.json({ access_token: 'made-up-provider-token' });
  if (at === '/api/session') return Response.json({ session: sessionIdFor('docs-reader') });
  if (at.endsWith('/session/person')) return Response.json({ person: { name: 'Reader' } });
  if (at.endsWith('/session/capabilities'))
    return Response.json({ ok: true, grants: [{ collection: 'docs', action: 'read' }] });
  if (at.endsWith('/docs/tree'))
    return Response.json({
      ok: true,
      folders: [{ id: 'folder', name: 'Handbook', parentId: null }],
      pages: ['one', 'two'].map((id) => ({
        id,
        folderId: 'folder',
        title: `Page ${id}`,
        version: 1,
      })),
    });
  if (at.endsWith('/docs/page')) {
    const body = JSON.parse(String(init?.body)) as { pageId: string };
    const business = at.includes('/b/bravo/') ? 'bravo' : 'alpha';
    reads.push({ business, page: body.pageId });
    return pageReply(business, body.pageId);
  }
  if (at.endsWith('/inbox/count')) return Response.json({ owed: 0 });
  if (at.endsWith('/sessions/list')) return Response.json({ sessions: [] });
  return Response.json({ refused: true, code: 'NOT_FOUND', names: [], fixes: [] }, { status: 404 });
}

export async function docsWorld(address = '/docs/', signedIn = true) {
  window.history.replaceState(null, '', address);
  const sessions = new SessionStore(window.sessionStorage);
  if (signedIn) sessions.set({ businessKey: 'alpha', email: 'ada@example.test', portal: null });
  const reads: PageRead[] = [];
  let expired = false;
  const own: typeof globalThis.fetch = (input, init) =>
    Promise.resolve(docsReply(input, init, reads, () => expired));
  const { fetch } = signInStandIn(own, {
    'ada@example.test': 'alpha',
    'bea@example.test': 'alpha',
  });
  const draw = () => (
    <Root
      window={window}
      sessions={sessions}
      storage={window.sessionStorage}
      gotrueUrl="http://identity.invalid"
      apiOrigin=""
      fetch={fetch}
      panels={{ ...PANELS, notes: { label: 'Docs', ariaLabel: 'Docs dock', route: 'agency:docs' } }}
    />
  );
  let view = await mount(draw());
  await settle();
  return {
    get view() {
      return view;
    },
    sessions,
    reads,
    expire: async () => {
      expired = true;
      await act(() => {
        window.dispatchEvent(new Event('online'));
      });
      await settle();
      expired = false;
    },
    reload: async () => {
      await view.unmount();
      view = await mount(draw());
      await settle();
    },
  };
}

export async function signIn(view: Mounted, email: string): Promise<void> {
  await view.type('#signin-email', email);
  await view.type('#signin-password', 'made-up-password');
  await view.click('form.signin__form button[type="submit"]');
  await settle();
}

export async function back(): Promise<void> {
  await act(async () => {
    const moved = new Promise((done) => {
      window.addEventListener('popstate', done, { once: true });
    });
    window.history.back();
    await moved;
  });
  await settle();
}
