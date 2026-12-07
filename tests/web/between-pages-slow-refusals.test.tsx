// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
//
// #2616 through the whole application, Sol's slow refusals: the kept board is
// drawn when Tasks is come back to, and once a board read is refused it is
// never drawn again, whatever became of the refused read: superseded by the
// live channel's fallback (S2607-5), or its page left before the refusal
// landed (S2607-6).

import { afterEach, expect, it } from 'vitest';
import {
  ADA,
  cleanUp,
  lands,
  passes,
  signedInAsAda,
  watch,
  withSlowClock,
} from './between-pages-support.tsx';

afterEach(cleanUp);

it('S2607-5: with the live channel out, a board refused after 35 s is never drawn again once refused', async () => {
  await withSlowClock(async () => {
    const { api, view, move } = await signedInAsAda();
    await move('/inbox/');
    await lands();
    // The live channel is out (503), so the board falls back to reading again every 30 s.
    api.state.board = 'refuse-slowly';
    await move('/projects/');
    await lands();
    expect(view.text()).toContain(ADA);
    await passes(35_000);
    expect(api.state.refused).toBeGreaterThan(0);
    expect(view.text()).not.toContain(ADA);
    // Later refusals keep landing (65 s, 95 s): nothing of the kept board comes back.
    const seen = watch(view);
    await passes(60_000);
    expect(seen()).not.toContain(ADA);
  });
});

it('S2607-6: a refusal that lands after the page was left draws nothing on return', async () => {
  await withSlowClock(async () => {
    const { api, view, move } = await signedInAsAda();
    await move('/inbox/');
    await lands();
    api.state.board = 'refuse-slowly';
    await move('/projects/');
    await lands();
    expect(view.text()).toContain(ADA);
    await passes(10_000);
    await move('/inbox/');
    await lands();
    await passes(30_000);
    expect(api.state.refused).toBeGreaterThan(0);
    api.state.board = 'hold';
    const seen = watch(view);
    await move('/projects/');
    await lands();
    expect(seen()).not.toContain(ADA);
    expect(view.text()).toContain('Loading the board');
  });
});
