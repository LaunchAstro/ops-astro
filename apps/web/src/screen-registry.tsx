// SPDX-License-Identifier: AGPL-3.0-only
//
// The screen each authenticated route draws; each open one is in `open-screens.tsx`.
//
// The route registry is the router, so the screens are looked up by route id
// rather than chosen by comparing strings. Keyed by `AuthenticatedRouteId`, a
// route added to the registry without a screen here fails the typecheck
// instead of falling through to whichever screen a bare `else` happened to
// draw.

import { Fragment, type ReactElement, type ReactNode } from 'react';
import { Gallery } from '@launchastro/ui';
import { type AuthenticatedRouteId, type ParamsOf, type RouteMatch } from './routes.ts';
import type { PanelId } from './panels.ts';
export { drawOpenScreen, type OpenContext } from './open-screens.tsx';
import { tabRollupFloor } from './data/rollup-floor.ts';
import type { OperationsClient } from './operations/client.ts';
// The command catalogue follows each named page import to its own screen.
import { ClientsPage } from './client-views/ClientsPage.tsx';
import { BrandVoicePage } from './client-views/BrandVoicePage.tsx';
import { RoadmapPage } from './client-views/RoadmapPage.tsx';
import { ReferencesPage } from './client-views/ReferencesPage.tsx';
import { VoicePackPage } from './client-views/VoicePackPage.tsx';
import { WebsitePage } from './client-views/WebsitePage.tsx';
import { ConnectionsScreen } from './screens/Connections.tsx';
import { ConversationScreen } from './screens/Conversation.tsx';
import { AccessScreen } from './screens/Access.tsx';
import { InboxScreen } from './screens/Inbox.tsx';
import { MapsScreen } from './screens/Maps.tsx';
import { DocsScreen } from './screens/Docs.tsx';
import { clientNamedIn } from './client-address.ts';
import { MapScreen } from './screens/Map.tsx';
import { ExecutiveScreen } from './screens/Executive.tsx';
import { ReviewWorkspaceScreen } from './screens/review/ReviewWorkspace.tsx';
import { OnboardingScreen } from './screens/Onboarding.tsx';
import { OperationsScreen } from './screens/Operations.tsx';
import { Projects } from './screens/Projects.tsx';
import { SettingsGeneralScreen } from './screens/SettingsGeneral.tsx';
import { AuthenticatorSetup } from './screens/settings/authenticator.tsx';
import { OwnSessions } from './screens/settings/sessions.tsx';
import type { LayoutStore } from './shell/layout-store.ts';
import { TaskDetailScreen } from './screens/TaskDetail.tsx';
import { TaskUnnamed } from './screens/task/Absent.tsx';
import { TodosScreen } from './screens/todos/Todos.tsx';
import { ChatScreen } from './screens/Chat.tsx';
import { TeamScreen } from './screens/Team.tsx';
import { TelemetryScreen } from './screens/Telemetry.tsx';
import type { ConversationTab, PanelDoor } from './screens/task/Perspectives.tsx';
import type { TaskPanelHost } from './screens/task/panel-host.ts';
import type { PageContext } from './screens/task/task-prefill.ts';
import type { SplitPageOptions } from './screens/task/SplitTaskPage.tsx';

export type { TaskPanelHost };

/** What the application hands whichever screen the address resolves to. */
export interface ScreenContext<Id extends AuthenticatedRouteId = AuthenticatedRouteId> {
  readonly client: OperationsClient;
  readonly grantKey: string;
  /** The route's parameters, decoded. */
  readonly params: ParamsOf<Id>;
  /** Why the board was reached instead of the address that was held. */
  readonly notice: ReactNode;
  readonly storage: Storage | null;
  readonly layoutStore?: LayoutStore;
  readonly dockHistory?: SplitPageOptions['dockHistory'];
  /** Absent where no panel can open, and then a door cannot be pressed. */
  readonly taskPanel?: TaskPanelHost;
  readonly fileTask?: ((page: PageContext) => void) | null;
  /** Goes to an address inside the application. */
  readonly navigate: (path: string) => void;
  /** The whole address the screen is drawn at, query included: the page's, or a panel's place. */
  readonly address?: string;
  /** True where the screen is drawn in a dock panel: the page's address is then not its to write. */
  readonly inPanel?: boolean;
  /**
   * Opens a dock panel at a place by the gesture law (MP-3-4): false where
   * that panel has no tab, and absent where there is no dock.
   */
  readonly openPanel?: (id: PanelId, beside: boolean, place: string) => boolean;
}

/** What a client's own portal page is handed: the client in its address and the tab's storage. */
function ownClientProps(context: ScreenContext<OwnClientPage>) {
  const { client, grantKey, storage } = context;
  return { client, grantKey, clientId: context.params.client, storage };
}
type OwnClientPage = 'portal:brand-voice' | 'portal:brand-voice-references' | 'portal:website';

export const SCREENS: {
  readonly [Id in AuthenticatedRouteId]: (context: ScreenContext<Id>) => ReactElement;
} = {
  'agency:projects-board': (context) => (
    <>
      {context.notice === null ? null : (
        <p className="signin__ended" role="status" data-notice="other-business">
          {context.notice}
        </p>
      )}
      <Projects
        client={context.client}
        grantKey={context.grantKey}
        navigate={context.navigate}
        canFileTask={context.fileTask !== null && context.fileTask !== undefined}
        {...(context.taskPanel === undefined ? {} : { taskPanel: context.taskPanel })}
        {...(context.address === undefined ? {} : { address: context.address })}
        inPanel={context.inPanel === true}
      />
    </>
  ),
  'agency:agent-conversation': (context) => (
    <ConversationScreen
      client={context.client}
      grantKey={context.grantKey}
      conversationId={context.params.conversation}
    />
  ),
  // Keyed on the grant, so a change of business or person, or a sign-out (the
  // key's generation), starts the fleet's view state, open rows and repair
  // attempts over; a step-up keeps the reader, as `grantKeyOf` does everywhere.
  // An agency-wide rollup, so it re-reads on the tab's floor (LIVE-SYNC.md).
  'agency:connections': (context) => (
    <ConnectionsScreen
      key={context.grantKey}
      client={context.client}
      grantKey={context.grantKey}
      rollup={tabRollupFloor()}
    />
  ),
  // Executive is an agency-wide rollup as well (CS-1.2): it re-reads on the same floor.
  'agency:executive': (context) => (
    <ExecutiveScreen
      key={context.grantKey}
      client={context.client}
      grantKey={context.grantKey}
      rollup={tabRollupFloor()}
    />
  ),
  'agency:gallery': () => <Gallery />,
  'agency:onboarding': (context) => <OnboardingScreen client={context.client} />,
  // Settings ▸ General, then the person's own sessions (C58) and authenticator app (C59),
  // which post to their own account routes rather than to the settings commands.
  'agency:settings': (context) => (
    <>
      <SettingsGeneralScreen
        client={context.client}
        grantKey={context.grantKey}
        storage={context.storage}
      />
      <OwnSessions client={context.client} grantKey={context.grantKey} />
      <AuthenticatorSetup
        key={context.grantKey}
        grantKey={context.grantKey}
        client={context.client}
      />
    </>
  ),
  'agency:inbox': (context) => (
    <InboxScreen
      client={context.client}
      grantKey={context.grantKey}
      navigate={context.navigate}
      {...(context.address === undefined ? {} : { address: context.address })}
      {...(context.openPanel === undefined ? {} : { openPanel: context.openPanel })}
      {...(context.taskPanel === undefined ? {} : { taskPanel: context.taskPanel })}
    />
  ),
  'agency:clients': (context) => <ClientsPage {...context} />,
  'agency:leads': (context) => <ClientsPage {...context} />,
  'agency:chat': (context) => (
    <ChatScreen
      client={context.client}
      grantKey={context.grantKey}
      storage={context.storage}
      address={context.address ?? '/chat'}
      navigate={context.navigate}
      {...(context.taskPanel === undefined ? {} : { taskPanel: context.taskPanel })}
    />
  ),
  'agency:team': (context) => (
    <TeamScreen
      client={context.client}
      grantKey={context.grantKey}
      storage={context.storage}
      {...(context.address === undefined ? {} : { address: context.address })}
    />
  ),
  'agency:access': (context) => (
    <AccessScreen client={context.client} grantKey={context.grantKey} />
  ),
  'agency:telemetry': (context) => (
    <TelemetryScreen client={context.client} grantKey={context.grantKey} />
  ),
  'agency:operations': (context) => (
    <OperationsScreen
      client={context.client}
      grantKey={context.grantKey}
      address={context.address}
    />
  ),
  'agency:maps': (context) => (
    <MapsScreen client={context.client} grantKey={context.grantKey} rollup={tabRollupFloor()} />
  ),
  'agency:docs': (context) => (
    <DocsScreen
      client={context.client}
      grantKey={context.grantKey}
      rollup={tabRollupFloor()}
      address={context.address}
      navigate={context.navigate}
      inPanel={context.inPanel}
      at={clientNamedIn(context.address)}
    />
  ),
  'agency:map': (context) => (
    <MapScreen
      key={`${context.grantKey}\u0000${context.params.key}`}
      client={context.client}
      grantKey={context.grantKey}
      mapKey={context.params.key}
    />
  ),
  'agency:task-detail': (context) => (
    <TaskDetailScreen
      client={context.client}
      grantKey={context.grantKey}
      taskKey={context.params.key}
      {...(context.address === undefined ? {} : { address: context.address })}
      layoutStore={context.layoutStore}
      dockHistory={context.dockHistory}
      onNewTask={context.fileTask ?? undefined}
      {...(context.taskPanel === undefined
        ? {}
        : {
            onOpenPanel: (door: PanelDoor, tab?: ConversationTab) => {
              context.taskPanel?.open(context.params.key, door, tab);
            },
            onOpenTask: (key: string, origin?: HTMLElement) =>
              context.taskPanel?.open(key, 'open', undefined, false, origin),
            changes: context.taskPanel.changes,
          })}
    />
  ),
  // Keyed on the grant and the review, so a change of business, person or review starts the
  // marked spot and an unsent pin over.
  'agency:review-workspace': (context) => (
    <ReviewWorkspaceScreen
      key={`${context.grantKey}:${context.params.review}`}
      client={context.client}
      grantKey={context.grantKey}
      reviewId={context.params.review}
      rollup={tabRollupFloor()}
    />
  ),
  'agency:task-unnamed': () => <TaskUnnamed />,
  'agency:todos': (context) => (
    <TodosScreen
      client={context.client}
      grantKey={context.grantKey}
      {...(context.taskPanel === undefined
        ? {}
        : {
            onOpen: (key: string) => {
              context.taskPanel?.open(key, 'open');
            },
            changes: context.taskPanel.changes,
          })}
    />
  ),
  'portal:brand-voice': (context) => <BrandVoicePage {...ownClientProps(context)} />,
  'portal:brand-voice-roadmap': (context) => (
    <RoadmapPage
      client={context.client}
      grantKey={context.grantKey}
      clientId={context.params.client}
    />
  ),
  'portal:voice-pack': (context) => (
    <VoicePackPage
      client={context.client}
      grantKey={context.grantKey}
      clientId={context.params.client}
    />
  ),
  'portal:brand-voice-references': (context) => <ReferencesPage {...ownClientProps(context)} />,
  'portal:website': (context) => <WebsitePage {...ownClientProps(context)} />,
};

/**
 * The screen a matched address draws, handed that route's own parameters.
 * Keyed on the grant: a screen's own state (a typed proposal, an outcome line)
 * was made under one business and person, so a switch that keeps the same
 * address, in the page or a dock panel, draws the screen afresh (#487).
 */
export function drawScreen<Id extends AuthenticatedRouteId>(
  match: RouteMatch<Id>,
  context: Omit<ScreenContext<Id>, 'params'>,
): ReactElement {
  return (
    <Fragment key={context.grantKey}>
      {SCREENS[match.id]({ ...context, params: match.params })}
    </Fragment>
  );
}
