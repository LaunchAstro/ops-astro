// SPDX-License-Identifier: AGPL-3.0-only
//
// The application: admitted owner, address and shared screen custody.
// Screens read through the real client; failed reads draw their failure.
// The packages/ui vocabulary supplies no rows or demonstration state.

import { useFrameKeys } from './data/held-keys.ts';
import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { ChatShell as Shell } from './screens/team/chat-shell.tsx';
import { FaceProvider } from './face.tsx';
import { SearchPalette, useSearch, useSearchKey } from './search.tsx';
import { pathTo } from './routes.ts';
import { ClientFrame, clientHomeOf, frameOf } from './client-frame.tsx';
import { drawContent, frameCustody, standsAlone } from './app-content.tsx';
import { useCanonicalAddress, useOfflineSince, usePersonName } from './app-state.ts';
import { StaffDirectory } from './staff-directory.tsx';
import { FrameStrip } from './strip.tsx';
import { HeldAddressNotice } from './held-address.tsx';
import { shellDock, useDockShell } from './dock/dock-props.tsx';
import { useAskOpensAgent } from './dock/agent-dock.ts';
import { useLastRoute } from './assistant/last-route.ts';
import { useDockPanel } from './screens/task/DockPanel.tsx';
import { TaskPinsProvider } from './screens/task/task-pins-context.tsx';
import { OperationsClient, type WireRefusal } from './operations/client.ts';
import { grantKeyOf, sessionGeneration, type Session } from './session/token.ts';
import { useSignedIn, type HeldNotice } from './session/use-signed-in.ts';
import { useStepUps } from './session/use-step-ups.ts';
import { useRenewal } from './session/use-renewal.tsx';
import { StepUpProviders } from './records/step-up-providers.tsx';
import { SignIn } from './screens/SignIn.tsx';
import { endThenSignOut, signOutEndedAccess } from './sign-out.ts';
import { takePendingWrites } from './session/pending-writes.ts';
import { PagePresenceProvider } from './views/presence.tsx';
import { PageFreshnessProvider } from './views/freshness.tsx';
import { AssistantView } from './views/assistant.tsx';
import { FrameMeta } from './app-meta.tsx';
import type { AppProps } from './app-props.ts';

export function App(props: AppProps): ReactElement {
  const [session, setSession] = useState<Session | null>(props.sessions.session);
  const navigate = props.navigate;
  const here = useCanonicalAddress(props.path, session !== null, navigate, clientHomeOf(session));

  // The narrow drawer (MP-2-8): any change of address closes it, a link in it included.
  const [navOpen, setNavOpen] = useState(false);
  useEffect(() => {
    setNavOpen(false);
  }, [here]);
  const offlineSince = useOfflineSince();
  const search = useSearch();

  // Why the board was reached instead of the address that was held. Drawn on
  // the board and nowhere else, and gone when this session is. The offer is the
  // server's answer on whether to name the business the address belongs to.
  const [notice, setNotice] = useState<HeldNotice | null>(null);
  // The person signed out here, so sign-in says their unsaved edit went with it (C58).
  const [signedOut, setSignedOut] = useState(false);

  const onSignedIn = useSignedIn(props, setSession, setNotice, setSignedOut);

  // **The session ending is a fact about the application, not about a screen.**
  // The client raises it once, from wherever the refusal arrived, and this is
  // the only handler. Held in a ref rather than closed over by the client's
  // memo: the address changes on every navigation and the client must not,
  // because a new client is a new read of everything on the page.
  //
  // **A refusal belongs to the session that made the request.** A client keeps
  // the bearer it was built with, and a call can be answered long after that
  // bearer stopped being anybody's session: two reads leave together, the first
  // 401 sends the person to sign-in, they sign in, and then the second arrives.
  // Acting on it would clear the session that replaced the one it was refusing
  // — signing the person out of a session no server ever refused. So the
  // session the client was built with comes back with the notification and the
  // whole action, not only the storage clear, is gated on it still being the
  // one in hand. Identity is the test: `setSession` is the only way a session
  // gets here, and every sign-in mints a new object.
  // `renewal` is set when the refusal is the keeper's renewal's own.
  const endedRef = useRef<(from: Session, refusal: WireRefusal, renewal?: true) => void>(() => {});
  const hereRef = useRef(here);
  hereRef.current = here;
  const sessionRef = useRef(session);
  sessionRef.current = session;
  endedRef.current = (from, refusal, renewal) => {
    if (sessionRef.current !== from) return;
    const expired = from.renewable === true && refusal.code === 'AUTH_SESSION_EXPIRED';
    // A renewable token runs out every hour: its keeper renews first, and only its refusal ends.
    if (expired && renewal === undefined && renewing.refused(from)) return;
    // Only the idle end keeps the drafts in the tab: the server's refusal says which ending it was.
    const idle = from.renewable === true && refusal.code === 'AUTH_SESSION_IDLE';
    props.sessions.end({
      address: hereRef.current,
      businessKey: from.businessKey,
      code: refusal.code,
      ...(idle ? { idle } : {}),
    });
    setSession(null);
    sessionRef.current = null;
    signOutEndedAccess(props, from, refusal.code);
    props.navigate(pathTo('agency:sign-in'));
  };

  const client = useMemo(
    () =>
      new OperationsClient({
        origin: props.apiOrigin,
        businessKey: session?.businessKey ?? 'alpha',
        signedIn: session !== null,
        admitted: (session?.portal ?? null) !== null,
        ...(session?.sessionId === undefined ? {} : { sessionId: session.sessionId }),
        fetch: props.fetch,
        onSessionEnded: (refusal) => {
          // This client's own session, not whatever is current when the answer lands.
          if (session !== null) endedRef.current(session, refusal);
        },
      }),
    [props.apiOrigin, props.fetch, session],
  );
  const clientGeneration = useMemo(() => sessionGeneration(), [client]);
  const grantKey = grantKeyOf(session);
  const bare = here.split(/[?#]/u)[0] ?? here;
  const portal = session?.portal ?? null;
  const team = portal === null ? session : null;
  const held = useFrameKeys(client, team !== null, bare);
  const frame = frameOf(bare, session, props.clientAccess, held);
  const { match, at, refused, rail, tabs, identity, face } = frame;
  const agentRoute = useLastRoute(match?.id ?? null, grantKey);
  const taskDock = useDockPanel({ client, grantKey, session: team, storage: props.storage });
  const agency = face === 'agency';
  const docked = useDockShell(client, team, props.storage, props, taskDock.panel, agency);
  useAskOpensAgent(docked.dock.change);

  // Clear locally, then drain saves, record session.end and clear only the ended cookie.
  const onSignOut = (): void => {
    const ended = session;
    const writes = clientGeneration === sessionGeneration() ? takePendingWrites(client) : [];
    props.sessions.clear();
    setSession(null);
    setNotice(null);
    setSignedOut(true);
    props.navigate(pathTo('agency:sign-in'));
    if (ended === null) return;
    void endThenSignOut(() => client.mutate('session.end', {}), props, ended, writes);
  };

  // The money step-up and signing in again (C59): `use-step-ups.ts`.
  const route = { apiOrigin: props.apiOrigin, fetch: props.fetch };
  const kept = { session, sessionRef, setSession };
  const { stepUp, signInAgain } = useStepUps(props, kept, client, route);
  // A renewable sign-in is renewed while used, warned before its idle end, and ended by the server.
  const renewing = useRenewal(session, props, (from, refusal) => {
    endedRef.current(from, refusal, true);
  });
  const { idleWarning } = renewing;

  const personName = usePersonName(client, team, props.storage);
  const onSwitch = (businessKey: string, address: string): void => {
    if (session === null) return;
    const moved = { ...session, businessKey };
    props.sessions.set(moved);
    setSession(moved);
    setNotice(null);
    props.navigate(address);
  };

  const screen = {
    client,
    grantKey,
    storage: props.storage,
    navigate,
    taskPanel: taskDock.host,
    openPanel: docked.dock.open,
    layoutStore: docked.store,
    dockHistory: docked.dock.history,
  };
  const searchable = session !== null && agency;
  useSearchKey(searchable, search.open);

  const signIn = (
    <SignIn
      gotrueUrl={props.gotrueUrl}
      apiOrigin={props.apiOrigin}
      fetch={props.fetch}
      onSignedIn={onSignedIn}
      ended={props.sessions.interruption}
      signedOut={signedOut}
    />
  );

  const content = drawContent({
    here,
    match,
    at,
    signedIn: session !== null,
    refused,
    signIn,
    onGo: () => props.navigate(pathTo('agency:projects-board')),
    screen: {
      ...screen,
      fileTask: taskDock.panel.file,
      address: here,
      notice:
        notice === null || session === null ? null : (
          <HeldAddressNotice
            offer={notice.offer}
            signedInTo={session.businessKey}
            onSwitch={onSwitch}
          />
        ),
    },
    open: props,
  });

  if (standsAlone(content, signIn)) return content;
  const title = refused ? 'Not available' : (match?.route.title ?? at?.page.label ?? 'Not found');
  const shown = { title, navigate, onSignOut, refused };
  if (portal !== null) {
    return (
      <>
        {idleWarning}
        <ClientFrame portal={portal} address={bare} page={content} {...shown} />
      </>
    );
  }
  // The client face has no dock (R17), and nobody signed out has one.
  const dockScreen = session === null || face === 'client' ? null : { ...screen, notice: null };
  // The Agent drawer (MP-7-11): a dock panel with no address, carrying this
  // page's standing scope only. Keyed on grantKey, so a change of business,
  // person or session drops every tab and a late reply has nowhere to land.
  // On an address no route matches it stays mounted on `agentRoute` (above the early returns: it
  // is a hook), held to resends only (#3100), so a lost question keeps its identity, unstored.
  const agent =
    dockScreen === null || agentRoute === null ? null : (
      <AssistantView
        key={grantKey}
        grantKey={grantKey}
        client={client}
        route={agentRoute}
        here={here}
        entry={null}
        unmatched={match === null}
      />
    );
  const framed = (
    <StepUpProviders on={session !== null} stepUp={stepUp} signInAgain={signInAgain}>
      {idleWarning}
      <TaskPinsProvider client={client} grantKey={grantKey} active={session !== null && agency}>
        <StaffDirectory
          client={team !== null && agency ? client : null}
          grantKey={grantKey}
          name={personName}
        >
          <PageFreshnessProvider>
            <PagePresenceProvider owner={grantKey}>
              <Shell
                face={face}
                reader={session === null ? null : screen}
                rail={rail}
                here={here}
                strip={
                  <FrameStrip
                    face={face}
                    identity={identity}
                    clientSlug={at?.client ?? null}
                    steps={props.steps}
                    onSearch={searchable ? search.open : null}
                    searchRef={search.box}
                    session={session}
                    personName={personName}
                    navigate={navigate}
                    onSignOut={onSignOut}
                  />
                }
                tabs={tabs}
                nav={{ open: navOpen, onToggle: setNavOpen }}
                onNavigate={navigate}
                meta={<FrameMeta offlineSince={offlineSince} signedIn={session !== null} />}
                title={title}
                {...shellDock(docked, dockScreen, agent)}
              >
                <FaceProvider face={face}>{content}</FaceProvider>
              </Shell>
              {search.showing && searchable ? (
                <SearchPalette
                  client={client}
                  onOpen={(address) => {
                    search.dismiss();
                    navigate(address);
                  }}
                  onClose={search.close}
                />
              ) : null}
            </PagePresenceProvider>
          </PageFreshnessProvider>
        </StaffDirectory>
      </TaskPinsProvider>
    </StepUpProviders>
  );
  const owner = { ...screen, path: here, sessionId: session?.sessionId, timer: agency };
  return frameCustody(owner, session !== null, searchable ? search.open : null, framed);
}
