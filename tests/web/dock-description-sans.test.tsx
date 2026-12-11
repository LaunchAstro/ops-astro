// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// R20261012: editable drawer text matches the reference mono fields. The
// description is mounted in its real dock task panel (`.dtp`) and drawn under
// the app's whole cascade, and the family read is the
// textarea's own. This replaces Sol's OW-130 dock case, whose sans reference
// sits inside the textarea, where Chromium computes no style for it.

import { afterEach, expect, it } from 'vitest';
import { editDescription, DESCRIPTION_BOX } from './rich-description-support.tsx';
import { drawnStyle } from './app-cascade.ts';
import { panel, serving } from './panel-fields-support.tsx';
import { unmountAll } from './perspective-support.tsx';

afterEach(unmountAll);

it('the description field in the dock task panel is drawn in the reference sans stack', async () => {
  const view = await panel(serving({ description: 'Description in the actual panel' }).client);
  await editDescription(view);
  expect(view.host.querySelector(DESCRIPTION_BOX)).not.toBeNull();
  const fonts = await drawnStyle(
    view.host.innerHTML,
    'font-family',
    { description: DESCRIPTION_BOX },
    { sans: 'var(--font-sans)', mono: 'var(--font-mono)' },
  );
  expect(fonts['sans']).not.toBe(fonts['mono']);
  expect(fonts['description']).toBe(fonts['sans']);
}, 30_000);
