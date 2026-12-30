// SPDX-License-Identifier: AGPL-3.0-only
//
// What a screen is handed, apart from the registry that draws it (`screen-registry.tsx`, which passes
// it on), so that file stays under its line limit. A type alone: no page is imported here, as the
// checks that follow a page to its route read the registry's own imports.

import type { ReactNode } from 'react';
import type { OperationsClient } from './operations/client.ts';
import type { PanelId } from './panels.ts';
import type { AuthenticatedRouteId, ParamsOf } from './routes.ts';
import type { TaskPanelHost } from './screens/task/panel-host.ts';
import type { SplitPageOptions } from './screens/task/SplitTaskPage.tsx';
import type { PageContext } from './screens/task/task-prefill.ts';
import type { LayoutStore } from './shell/layout-store.ts';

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
