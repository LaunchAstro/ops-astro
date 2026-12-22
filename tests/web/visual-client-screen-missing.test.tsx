// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
import { act } from 'react';
import { expect, it, vi } from 'vitest';
import { screenReady } from '../visual/boot.ts';
import { open } from './mp-2-1-support.tsx';

vi.mock('../../apps/web/src/client-views/client-screens.ts', () => {
  throw new TypeError('Missing module');
});

it('warns before reloading and rejects a capture when the client screen fails to load', async () => {
  const { view } = await open('/clients/');
  view.host.id = 'app';
  await act(vi.dynamicImportSettled);
  const warning = view.find('[role="alert"]');
  expect(warning?.textContent).toContain('Save any other changes before reloading this tab.');
  expect(warning?.querySelector('button:enabled')?.textContent).toBe('Reload this tab');
  expect(warning?.querySelector('a')).toBeNull();
  expect(screenReady).toThrow(/client screen/iu);
});
