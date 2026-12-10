// SPDX-License-Identifier: AGPL-3.0-only
//
// A client's login's frame: the client's strip (its name, a way back to its
// questionnaire, and Sign out) over the page's title and the page. No rail,
// tab row, face switch, search, timer or dock: a client opens one page
// (`clientFrameAt` in `route-views.tsx`), and the frame offers nothing else.

import type { MouseEvent, ReactElement, ReactNode } from 'react';
import type { SessionPortal } from '../../../packages/core-wire/src/index.ts';
import { FaceProvider } from './face.tsx';
import type { HeldKeys } from './data/held-keys.ts';
import { NO_CLIENT_GRANTS, type ClientAccess } from './manifest.ts';
import { ClientRefused, clientFrameAt, frameAt, type FrameAt } from './route-views.tsx';
import { pathTo } from './routes.ts';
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
 * The frame for `bare`: a client's login's own (`clientFrameAt`), which opens its questionnaire
 * alone, or the team's (`frameAt`) for a teammate and for nobody signed in. App hands a client's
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
  readonly title: string;
  readonly navigate: (path: string) => void;
  readonly onSignOut: () => void;
}

/** The client's strip: its mark and name, back to its landing, and Sign out at the far end. */
function ClientStrip(props: FrameProps): ReactElement {
  const { client } = props.portal;
  const home = landingOf(props.portal);
  // A plain press on the client's name moves in the app; any other is the browser's.
  const goHome = (event: MouseEvent<HTMLAnchorElement>): void => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      return;
    }
    event.preventDefault();
    props.navigate(home);
  };
  return (
    <header className="appbar" data-face="client">
      <a className="clienthdr clientframe__home" href={home} data-client-home onClick={goHome}>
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

/** The frame: the strip and the page's title over the page, or the shared refusal in its place. */
export function ClientFrame(
  props: FrameProps & { readonly refused: boolean; readonly page: ReactNode },
): ReactElement {
  return (
    <div className="clientframe" data-client-frame>
      <main className="main">
        <div className="chrome">
          <ClientStrip {...props} />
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
