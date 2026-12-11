// SPDX-License-Identifier: AGPL-3.0-only
//
// The address, as state, over the tab's real history.
//
// `pushState` plus a `popstate` listener rather than a router package: none is
// named in `docs/platform-construction.md`, the registry in `routes.ts` is what
// the application resolves through, and a hard reload of a task address has to
// land on that address (B5) — which is a server rewrite, not a router feature.
// The window is handed in, so a test drives this over jsdom's own history.

import { useEffect, useMemo, useState, type ReactElement } from 'react';
import { App } from './App.tsx';
import type { AppProps } from './app-props.ts';
import { dropSignInLink, withoutSignInLink } from './session/sign-in-link.ts';
import { TabHistory } from './tab-history.ts';
import { grantKeyOf } from './session/token.ts';

export interface RootProps extends Omit<AppProps, 'path' | 'navigate' | 'steps'> {
  readonly window: Window;
}

/** The whole address: a legacy one carries its client and tab in the query and hash. */
const addressOf = (at: Location): string => `${at.pathname}${at.search}${at.hash}`;

/**
 * The tab's own moves within the loaded page: Back, Forward and a fragment-only
 * move, which may come as `hashchange` alone. Each takes a sign-in service's
 * link off the address first (`sign-in-link.ts`), then the address is read again.
 */
function useTabMoves(tab: Window, history: TabHistory, moved: () => void): void {
  useEffect(() => {
    const onPop = (event: PopStateEvent): void => {
      dropSignInLink(tab);
      history.moved(event.state);
      moved();
    };
    const onHash = (): void => {
      dropSignInLink(tab);
      moved();
    };
    tab.addEventListener('popstate', onPop);
    tab.addEventListener('hashchange', onHash);
    return () => {
      tab.removeEventListener('popstate', onPop);
      tab.removeEventListener('hashchange', onHash);
    };
    // `moved` reads the same two, which is all it reads.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, history]);
}

export function Root(props: RootProps): ReactElement {
  const { window: tab, ...app } = props;
  // A sign-in service's link leaves the address before it is first read (`sign-in-link.ts`).
  const history = useMemo(() => {
    dropSignInLink(tab);
    return new TabHistory(tab, grantKeyOf(props.sessions.session));
  }, [tab, props.sessions]);
  // SessionStore changes before App navigates. Read it here, not from a render's session,
  // so a new owner's destination is cleared before it can be tagged as their choice.
  const owner = () => grantKeyOf(props.sessions.session);
  const read = (initial = false) => ({
    path: history.arrive(addressOf(tab.location), owner(), initial),
    canBack: history.canBack,
    canForward: history.canForward,
  });
  const [at, setAt] = useState(() => read(true));
  useTabMoves(tab, history, () => {
    setAt(read());
  });
  // An address the app pushes or replaces fires no event, so it is cleaned before it is written.
  const navigate = (to: string, options?: { readonly replace?: boolean }): void => {
    const next = withoutSignInLink(to);
    if (options?.replace === true) history.replace(next, owner());
    else history.push(next, owner());
    setAt(read());
  };
  return (
    <App
      {...app}
      path={at.path}
      navigate={navigate}
      steps={{
        canBack: at.canBack,
        canForward: at.canForward,
        onBack: () => {
          tab.history.back();
        },
        onForward: () => {
          tab.history.forward();
        },
      }}
    />
  );
}
