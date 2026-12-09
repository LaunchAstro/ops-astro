// SPDX-License-Identifier: AGPL-3.0-only
//
// `/password/#<token>`: an invited login's first password, or a reset's.

import type { ReactElement } from 'react';

export interface PasswordSetScreenProps {
  readonly path: string;
  readonly apiOrigin: string;
  readonly fetch: typeof globalThis.fetch;
  readonly tab: Pick<Window, 'location' | 'history'>;
}

export function PasswordSetScreen(_props: PasswordSetScreenProps): ReactElement {
  return <div data-screen="password-set" />;
}
