// SPDX-License-Identifier: AGPL-3.0-only
//
// A client login's frame: its name, onboarding pages and Sign out.

import { useEffect, useRef, type MouseEvent, type ReactElement, type ReactNode } from 'react';
import type { SessionPortal } from '../../../packages/core-wire/src/index.ts';
import { FaceProvider } from './face.tsx';
import type { HeldKeys } from './data/held-keys.ts';
import { CLIENT_PAGES, NO_CLIENT_GRANTS, type ClientAccess } from './manifest.ts';
import { ClientRefused, clientFrameAt, frameAt, type FrameAt } from './route-views.tsx';
import { ROUTES, pathTo } from './routes.ts';
import type { Session } from './session/token.ts';

/** Where a client's login lands with no one client: no page, so its frame draws the refusal. */
export const NO_CLIENT_LANDING = '/portal/';

/** Where a client's login lands: its questionnaire, or, with no one client, `NO_CLIENT_LANDING`. */
export const landingOf = (portal: SessionPortal): string =>
  portal.client === null
    ? NO_CLIENT_LANDING
    : pathTo('portal:brand-voice', { client: portal.client.id });

/** Where the root leads a signed-in session: a client's login's landing; none for a teammate. */
export const clientHomeOf = (session: Session | null): string | undefined =>
  session === null || session.portal === null ? undefined : landingOf(session.portal);

/**
 * The frame for `bare`: a client's login's own (`clientFrameAt`), or the team's (`frameAt`)
 * for a teammate and for nobody signed in. App hands a client's
 * login's session to none of the team's hooks (dock, person menu, frame keys), so they read nothing.
 */
export const frameOf = (
  bare: string,
  session: Session | null,
  access: ClientAccess | undefined,
  held: HeldKeys,
): FrameAt =>
  session === null || session.portal === null
    ? frameAt(bare, session?.businessKey ?? null, access ?? NO_CLIENT_GRANTS, held)
    : clientFrameAt(bare, session.portal);

interface FrameProps {
  readonly portal: SessionPortal;
  readonly address: string;
  readonly title: string;
  readonly navigate: (path: string) => void;
  readonly onSignOut: () => void;
}

function follow(event: MouseEvent<HTMLAnchorElement>, navigate: FrameProps['navigate']): void {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
    return;
  event.preventDefault();
  navigate(event.currentTarget.pathname);
}

/** The client's strip: its mark and name, back to its landing, and Sign out at the far end. */
function ClientStrip(props: FrameProps): ReactElement {
  const { client } = props.portal;
  const home = landingOf(props.portal);
  return (
    <header className="appbar" data-face="client">
      <a
        className="clienthdr clientframe__home"
        href={home}
        data-client-home
        onClick={(event) => follow(event, props.navigate)}
      >
        <span className="clienthdr__mark" aria-hidden="true">
          {client === null ? '' : client.name.slice(0, 1).toUpperCase()}
        </span>
        {client === null ? null : <span className="clienthdr__name">{client.name}</span>}
      </a>
      <button className="btn btn--sm clientframe__out" type="button" onClick={props.onSignOut}>
        Sign out
      </button>
    </header>
  );
}

/** The client's pages as tabs. On a phone the row scrolls sideways, to the page showing. */
function ClientTabs(props: FrameProps & { readonly clientId: string }): ReactElement {
  const row = useRef<HTMLElement>(null);
  useEffect(() => {
    const showing = row.current?.querySelector<HTMLElement>('[aria-current]');
    if (row.current === null || showing === null || showing === undefined) return;
    row.current.scrollLeft =
      showing.offsetLeft - (row.current.clientWidth - showing.offsetWidth) / 2;
  }, [props.address]);
  return (
    <nav className="routetabs clientframe__nav" aria-label="Your pages" ref={row}>
      {CLIENT_PAGES.map((id) => {
        const href = pathTo(id, { client: props.clientId });
        return (
          <a
            key={id}
            className="routetabs__t"
            href={href}
            aria-current={props.address === href ? 'page' : undefined}
            onClick={(event) => follow(event, props.navigate)}
          >
            {ROUTES[id].title}
          </a>
        );
      })}
    </nav>
  );
}

/** The frame: the strip and the page's title over the page, or the shared refusal in its place. */
export function ClientFrame(
  props: FrameProps & { readonly refused: boolean; readonly page: ReactNode },
): ReactElement {
  const { client } = props.portal;
  return (
    <div className="clientframe" data-client-frame>
      <main className="main">
        <div className="chrome">
          <ClientStrip {...props} />
          {client === null ? null : <ClientTabs {...props} clientId={client.id} />}
          <header className="topbar">
            <div className="topbar__title">
              <h1 className="t-title">{props.title}</h1>
            </div>
          </header>
        </div>
        <div className="content">
          <FaceProvider face="client" own>
            {props.refused ? <ClientRefused /> : props.page}
          </FaceProvider>
        </div>
      </main>
    </div>
  );
}
