// SPDX-License-Identifier: AGPL-3.0-only
import type { ReactElement } from 'react';
import { StripPresence } from './views/presence.tsx';
import { StripFreshness } from './views/freshness.tsx';

export function FrameMeta(props: {
  readonly offlineSince: string | null;
  readonly signedIn: boolean;
}): ReactElement {
  return (
    <>
      <StripFreshness
        fallback={
          props.offlineSince === null ? null : { state: 'offline', lastRead: props.offlineSince }
        }
      />
      {props.signedIn ? <StripPresence /> : null}
    </>
  );
}
