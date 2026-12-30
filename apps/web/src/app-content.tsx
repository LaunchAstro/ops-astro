// SPDX-License-Identifier: AGPL-3.0-only
//
// What the application draws inside the shell for an address: a screen, a
// public page (C81's legal documents), sign-in, a manifest page's placeholder or refusal, or not-found.

import type { ReactElement } from 'react';
import { LateSaveProvider } from '@launchastro/ui';
import { BoardEditProvider } from './screens/projects/board-edit-context.tsx';
import { AssignmentProvider } from './screens/task/assignment-context.tsx';
import { CommentCustodyProvider } from './screens/task/comment-custody-context.tsx';
import { ScoresCustodyProvider } from './screens/task/scores-custody-context.tsx';
import { timerFrame } from './screens/task/task-timer-context.tsx';
import { KeptPages } from './shell/kept-pages.tsx';
import { gateOf } from './route-gate.ts';
import type { OpenRouteId, RouteMatch } from './routes.ts';
import { SignedOutFrame } from './screens/signed-out-frame.tsx';
import type { PageMatch } from './manifest.ts';
import { ClientRefused, NotFound, PagePlaceholder, SignedInAlready } from './route-views.tsx';
import {
  drawOpenScreen,
  drawScreen,
  type OpenContext,
  type ScreenContext,
} from './screen-registry.tsx';

/**
 * The pages a person reaches from a mailed link or a forgotten password. Signed out, each is
 * drawn as sign-in is, with none of the team's menu, search or timer around it.
 */
const ALONE: ReadonlySet<OpenRouteId> = new Set<OpenRouteId>([
  'agency:enrol',
  'agency:password',
  'agency:forgot-password',
]);

/** Whether what was drawn is a whole page already: sign-in, or a page in the signed-out frame. */
export const standsAlone = (content: ReactElement, signIn: ReactElement): boolean =>
  content === signIn || content.type === SignedOutFrame;

export function drawContent(props: {
  readonly here: string;
  readonly match: RouteMatch | null;
  readonly at: PageMatch | null;
  readonly signedIn: boolean;
  /** The address names a client the session holds no grant on. */
  readonly refused: boolean;
  readonly signIn: ReactElement;
  /** Where "Go to Tasks" goes for a person already signed in. */
  readonly onGo: () => void;
  readonly screen: Omit<ScreenContext, 'params'>;
  /** What a public page reads with: the API's origin and the fetch. */
  readonly open: OpenContext;
}): ReactElement {
  const { match, at } = props;
  // A manifest page with no screen yet: sign-in first, then the grant check.
  if (match === null && at !== null) {
    if (!props.signedIn) return props.signIn;
    return props.refused ? <ClientRefused /> : <PagePlaceholder page={at.page} />;
  }
  // A built page at a client's address is refused exactly as its placeholder is: the screen
  // never draws, and never reads, for a client the session holds no grant on.
  if (match !== null && props.signedIn && props.refused) {
    return <ClientRefused />;
  }
  const gate = gateOf(match, props.signedIn);
  switch (gate.kind) {
    case 'not-found':
      return <NotFound path={props.here} />;
    case 'sign-in':
      return props.signIn;
    case 'open': {
      const page = drawOpenScreen(gate.match, props.open);
      if (props.signedIn || !ALONE.has(gate.match.id)) return page;
      return <SignedOutFrame title={gate.match.route.title}>{page}</SignedOutFrame>;
    }
    case 'signed-in-already':
      return <SignedInAlready onGo={props.onGo} />;
    case 'screen':
      return drawScreen(gate.match, props.screen);
  }
}

/** Who the frame belongs to: the timer's owner, the address in hand and the provider session. */
type FrameOwner = Parameters<typeof timerFrame>[0] & {
  readonly path: string;
  /** The provider session the grant key does not name: a new one starts the kept reads afresh. */
  readonly sessionId: string | undefined;
  /**
   * The person's own timer belongs to the agency face: the client face, and
   * its preview, never asks for it (MP-2-4: a client login is not served it).
   */
  readonly timer: boolean;
};

/**
 * The command custodians outlive page, panel and ordinary authorised rereads.
 * With site data blocked there is no tab storage: they keep recovery in memory,
 * and one line says so. Each page's scroll is kept between pages for the grant
 * (#2596).
 */
export function frameCustody(
  owner: FrameOwner,
  active: boolean,
  select: (() => void) | null,
  children: ReactElement,
): ReactElement {
  const framed = timerFrame(
    owner,
    active && owner.timer,
    select,
    <AssignmentProvider
      client={owner.client}
      grantKey={owner.grantKey}
      storage={owner.storage ?? null}
    >
      <CommentCustodyProvider
        client={owner.client}
        grantKey={owner.grantKey}
        storage={owner.storage ?? null}
      >
        <ScoresCustodyProvider
          client={owner.client}
          grantKey={owner.grantKey}
          storage={owner.storage ?? null}
        >
          <BoardEditProvider
            client={owner.client}
            grantKey={owner.grantKey}
            storage={owner.storage ?? null}
          >
            {active && (owner.storage ?? null) === null ? (
              <p className="banner banner--hint" data-tab-only-recovery>
                Site data is blocked in this browser, so an interrupted change can be recovered only
                in this tab.
              </p>
            ) : null}
            {children}
          </BoardEditProvider>
        </ScoresCustodyProvider>
      </CommentCustodyProvider>
    </AssignmentProvider>,
  );
  return (
    <KeptPages grantKey={owner.grantKey} sessionId={owner.sessionId} path={owner.path}>
      <LateSaveProvider owner={JSON.stringify([owner.grantKey, owner.sessionId])}>
        {framed}
      </LateSaveProvider>
    </KeptPages>
  );
}
