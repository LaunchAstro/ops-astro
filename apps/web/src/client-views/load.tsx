// SPDX-License-Identifier: AGPL-3.0-only
import { lazy, Suspense, type ReactElement } from 'react';
import { Banner, Button, Empty } from '@launchastro/ui';

interface LoadedScreenProps {
  readonly draw: (screens: typeof import('./client-screens.ts')) => ReactElement;
}

function Unavailable(): ReactElement {
  return (
    <Banner
      tone="bad"
      action={<Button onClick={() => window.location.reload()}>Reload this tab</Button>}
    >
      <span data-client-screen-error="">
        This page did not load. Save any other changes before reloading this tab.
      </span>
    </Banner>
  );
}

// React keeps the module. The mounted page supplies its current props when the code arrives.
const LoadedScreen = lazy(async () => {
  const screens = await import('./client-screens.ts').catch(() => null);
  return {
    default: screens === null ? Unavailable : ({ draw }: LoadedScreenProps) => draw(screens),
  };
});

const loading = (
  <div role="status" data-outcome="loading">
    <Empty look="inline" title="Loading…" />
  </div>
);

export function clientScreen(draw: LoadedScreenProps['draw']): ReactElement {
  return (
    <div data-client-screen="">
      <Suspense fallback={loading}>
        <LoadedScreen draw={draw} />
      </Suspense>
    </div>
  );
}
