// SPDX-License-Identifier: AGPL-3.0-only
//
// The screen each open route draws: a public route other than sign-in, drawn from public reads
// with or without a session. Kept apart from the authenticated registry so each stays under its
// line cap; `screen-registry.tsx` passes these on.

import type { ReactElement } from 'react';
import type { OpenRouteId, ParamsOf, RouteMatch } from './routes.ts';
import { EnrolScreen } from './screens/Enrol.tsx';
import { legalPage } from './screens/Legal.tsx';
import { ForgotPasswordScreen } from './screens/ForgotPassword.tsx';
import { PasswordSetScreen } from './screens/PasswordSet.tsx';

/** What an open route's screen is handed: the public reads only, never the session's client. */
export interface OpenContext {
  readonly apiOrigin: string;
  readonly fetch: typeof globalThis.fetch;
  /** The whole address, its query included: an evidence link pins a version there. */
  readonly path: string;
}

/** The screen each open route draws, with or without a session; keyed so none is missed. */
const OPEN_SCREENS: {
  readonly [Id in OpenRouteId]: (params: ParamsOf<Id>, context: OpenContext) => ReactElement;
} = {
  // Keyed by the whole address: a new link arriving in the same document is a
  // new page, which takes its own token and clears its own fragment.
  'agency:enrol': (_, context) => (
    <EnrolScreen
      key={context.path}
      path={context.path}
      apiOrigin={context.apiOrigin}
      fetch={context.fetch}
      tab={globalThis.window}
    />
  ),
  'agency:forgot-password': (_, context) => (
    <ForgotPasswordScreen apiOrigin={context.apiOrigin} fetch={context.fetch} />
  ),
  'agency:password': (_, context) => (
    <PasswordSetScreen
      key={context.path}
      path={context.path}
      apiOrigin={context.apiOrigin}
      fetch={context.fetch}
      tab={globalThis.window}
    />
  ),
  'agency:legal': (params, context) =>
    legalPage({ business: params.business }, params.document, context),
  'agency:installation-legal': (params, context) =>
    legalPage('installation', params.document, context),
};

export function drawOpenScreen<Id extends OpenRouteId>(
  match: RouteMatch<Id>,
  context: OpenContext,
): ReactElement {
  return OPEN_SCREENS[match.id](match.params, context);
}
