// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// The line that asks a team member to set up two-factor sign-in (Q165): drawn
// in the application over a stand-in API, on the server's word alone. What the
// server says, and to whom, is tests/api/two-factor-preference.test.ts's.

import { act, type ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../apps/web/src/App.tsx';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { AuthenticatorSetup } from '../../apps/web/src/screens/settings/authenticator.tsx';
import { SessionStore, type Session } from '../../apps/web/src/session/token.ts';
import { TwoFactorBar } from '../../apps/web/src/two-factor-bar.tsx';
import { mount } from '../surfaces/mount.tsx';
import { store } from './draft-support.tsx';

const BAR = '[data-two-factor-bar]';
const OPEN = `${BAR} .btn`;
const AWAY = `${BAR} button[aria-label="Put away until tomorrow"]`;
const NOON = new Date(2026, 11, 28, 12);

interface Said {
  secondFactor?: unknown;
  secondFactorReset?: unknown;
  preferences: Record<string, unknown>;
}

/** An API that answers the preference calls from `said`, and leaves every other call waiting. */
function server(said: Said, status: { read?: number; save?: number } = {}) {
  const { read = 200, save = 200 } = status;
  const saves: Record<string, unknown>[] = [];
  const reads = { count: 0 };
  const denied = { refused: true, code: 'SCOPE_NOT_GRANTED', names: [], fixes: [] };
  const fetch = (async (url: string | URL, init?: RequestInit) => {
    const path = String(url);
    if (path.endsWith('/preference/read')) {
      reads.count += 1;
      const body = read === 200 ? { ok: true, ...said } : denied;
      return await Promise.resolve(Response.json(body, { status: read }));
    }
    if (path.endsWith('/preference/save')) {
      const { preference, value } = JSON.parse(String(init?.body)) as Record<string, unknown>;
      saves.push({ preference, value });
      if (save === 200) said.preferences[String(preference)] = value;
      const body = save === 200 ? { recordId: null, revision: null } : denied;
      return await Promise.resolve(Response.json(body, { status: save }));
    }
    return await new Promise<Response>(() => {});
  }) as typeof globalThis.fetch;
  return { fetch, saves, reads, client: () => clientOver(fetch) };
}
const clientOver = (fetch: typeof globalThis.fetch): OperationsClient =>
  new OperationsClient({ origin: '', businessKey: 'alpha', signedIn: true, fetch });

const flushed = async (): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(20);
  });
};

const went: string[] = [];
const bar = (client: OperationsClient): ReactElement => (
  <TwoFactorBar client={client} grantKey="alpha:ana" navigate={(path) => void went.push(path)} />
);
async function drawn(element: ReactElement) {
  const view = await mount(element);
  await flushed();
  return view;
}

type View = Awaited<ReturnType<typeof mount>>;
const barIn = (view: View): Element | null => view.find('[data-two-factor-bar]');
const cardIn = (view: View): Element | null => view.find('[data-factor="panel"]');

const scrolled = vi.fn();
beforeEach(() => {
  went.length = 0;
  scrolled.mockClear();
  vi.useFakeTimers({ now: NOON, toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    value: scrolled,
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the two-factor bar', () => {
  it('asks in one line, as a status, with a button that opens the card', async () => {
    const view = await drawn(bar(server({ secondFactor: false, preferences: {} }).client()));
    expect(view.find(`${BAR} [role="status"] .banner__body`)?.textContent).toBe(
      'Protect your login: set up two-factor sign-in.',
    );
    await view.click(OPEN);
    expect(went).toEqual(['/settings#authenticator']);
  });

  it.each<[string, Said, number]>([
    ['the login has one', { secondFactor: true, preferences: {} }, 200],
    ['the server does not say', { preferences: {} }, 200],
    ['the read is refused', { secondFactor: false, preferences: {} }, 403],
  ])('draws nothing when %s', async (_name, said, read) => {
    const view = await drawn(bar(server(said, { read }).client()));
    expect(barIn(view)).toBeNull();
  });

  it('goes by itself once the set-up has given the tab a new sign-in', async () => {
    const said: Said = { secondFactor: false, preferences: {} };
    const api = server(said);
    const view = await drawn(bar(api.client()));
    expect(barIn(view)).not.toBeNull();
    said.secondFactor = true;
    await view.render(bar(api.client()));
    await flushed();
    expect(barIn(view)).toBeNull();
  });
});

describe('the two-factor bar, put away', () => {
  it('is put away for the day on every device, and is back the next day', async () => {
    const api = server({ secondFactor: false, preferences: {} });
    const view = await drawn(bar(api.client()));
    await view.click(AWAY);
    await flushed();
    expect(barIn(view)).toBeNull();
    expect(api.saves).toEqual([{ preference: 'twoFactor.putAwayOn', value: '2026-12-28' }]);
    await view.unmount();

    const elsewhere = await drawn(bar(api.client()));
    expect(barIn(elsewhere), 'another device, the same day').toBeNull();
    await elsewhere.unmount();

    vi.setSystemTime(new Date(2026, 11, 29, 0, 1));
    expect(barIn(await drawn(bar(api.client()))), 'the next day').not.toBeNull();
  });

  it('behind a reset it cannot be put away, and an earlier putting-away does not count', async () => {
    const said: Said = {
      secondFactor: false,
      secondFactorReset: true,
      preferences: { 'twoFactor.putAwayOn': '2026-12-28' },
    };
    const api = server(said);
    const view = await drawn(bar(api.client()));
    expect(view.find(`${BAR} [role="status"] .banner__body`)?.textContent).toBe(
      'Your password alone opens your account: your second sign-in step was reset. Set up a new one now.',
    );
    expect(view.find(AWAY)).toBeNull();
    await view.click(OPEN);
    expect(went).toEqual(['/settings#authenticator']);
    // The new one stands: it goes by itself, with the sign-in the set-up gave.
    said.secondFactor = true;
    delete said.secondFactorReset;
    await view.render(bar(api.client()));
    await flushed();
    expect(barIn(view)).toBeNull();
  });

  it('stays away in this tab when the save is refused', async () => {
    const api = server({ secondFactor: false, preferences: {} }, { save: 403 });
    const view = await drawn(bar(api.client()));
    await view.click(AWAY);
    await flushed();
    expect(barIn(view)).toBeNull();
  });
});

/** Stands in for the browser's size watcher; holds what each live one would call. */
function watched(): (() => void)[] {
  const grows: (() => void)[] = [];
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(grown: () => void) {
        grows.push(grown);
      }
      observe(): void {}
      disconnect(): void {
        grows.length = 0;
      }
    },
  );
  return grows;
}

describe('the card it opens', () => {
  it('is brought into view and takes the focus when the address asks for it, and only then', async () => {
    const card = (asked: boolean): ReactElement => (
      <AuthenticatorSetup
        client={server({ preferences: {} }).client()}
        grantKey="a"
        asked={asked}
      />
    );
    const view = await drawn(card(false));
    expect(scrolled).not.toHaveBeenCalled();
    await view.render(card(true));
    expect(scrolled).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(cardIn(view));
  });

  it('is kept in view while the page grows above it, until the person does something', async () => {
    const grows = watched();
    const client = server({ preferences: {} }).client();
    await drawn(<AuthenticatorSetup client={client} grantKey="a" asked />);
    expect(grows).toHaveLength(1);
    grows[0]?.();
    expect(scrolled).toHaveBeenCalledTimes(2);
    window.dispatchEvent(new Event('pointerdown'));
    expect(grows).toEqual([]);
  });

  it('is shown again by the bar where it is already on the page, without a move', async () => {
    const client = server({ secondFactor: false, preferences: {} }).client();
    const view = await drawn(
      <>
        {bar(client)}
        <AuthenticatorSetup client={client} grantKey="a" />
      </>,
    );
    await view.click(OPEN);
    expect(document.activeElement).toBe(cardIn(view));
    expect(went).toEqual([]);
  });
});

const app = (api: ReturnType<typeof server>, path: string, portal: Session['portal'] = null) => {
  const storage = store();
  const sessions = new SessionStore(storage);
  sessions.set({ email: 'ana@example.test', businessKey: 'alpha', portal });
  return (
    <App
      path={path}
      navigate={(to) => void went.push(to)}
      sessions={sessions}
      storage={storage}
      gotrueUrl="https://identity.invalid"
      apiOrigin=""
      fetch={api.fetch}
    />
  );
};

describe('in the application', () => {
  it.each(['/me/notifications/', '/settings', '/team', '/chat'])(
    'stands above the staff page %s',
    async (path) => {
      const view = await drawn(app(server({ secondFactor: false, preferences: {} }), path));
      expect(view.all(BAR)).toHaveLength(1);
    },
  );

  it.each([
    ['/settings#authenticator', true],
    ['/settings', false],
  ])('at %s the focus is on the card: %s', async (path, focused) => {
    const view = await drawn(app(server({ secondFactor: false, preferences: {} }), path));
    const card = cardIn(view);
    expect(card, 'setup: the card is drawn').not.toBeNull();
    expect(document.activeElement === card).toBe(focused);
  });

  it('is never drawn for a client, even were the server to say so', async () => {
    const id = '11111111-1111-4111-8111-111111111111';
    const portal: Session['portal'] = { client: { id, name: 'Made-up client' } };
    const api = server({ secondFactor: false, preferences: {} });
    const view = await drawn(app(api, `/portal/${id}/brand-voice/`, portal));
    expect(view.find('[data-client-frame]'), 'setup: the client’s frame').not.toBeNull();
    expect(barIn(view)).toBeNull();
  });

  it('adds no preference read of its own to a page’s opening', async () => {
    const api = server({ secondFactor: false, preferences: {} });
    await drawn(app(api, '/me/notifications/'));
    expect(api.reads.count).toBe(1);
  });
});
