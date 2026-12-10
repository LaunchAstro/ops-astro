// SPDX-License-Identifier: AGPL-3.0-only
//
// P6 (docs/plan/sandbox-contract.md, section 6) within one running proxy: when
// the store dies between the daemon's create and the record's write, the
// daemon holds a container no record names. The same proxy, with no restart,
// sweeps it on its timer once the store is back, and serves nothing until
// that sweep is done. Against the fixture's doubles.

import { expect, it } from 'vitest';
import {
  C,
  create,
  GRACE,
  containerId,
  op,
  record,
  opened,
  S1_WALL,
  T0,
  UNAVAILABLE,
  world,
} from './proxy-state-fixture.ts';

it('a container whose record write failed is swept by the same proxy once the store is back', async () => {
  const w = world();
  const state = await opened(w);
  w.crashAfterCreate = true;
  expect(await state.handle(create(C))).toMatchObject({ ok: false, reason: 'internal' });
  expect(w.held.size).toBe(1);
  expect(await state.handle(create(C))).toEqual(UNAVAILABLE);

  w.crash = false;
  w.crashAfterCreate = false;
  w.now = T0 + S1_WALL + GRACE + 1;
  await state.tick();
  await state.tick();

  expect(w.held.size).toBe(0);
});

it('a failed recovery sweep denies operations and retries after the existing thirty-second interval', async () => {
  const w = world();
  const state = await opened(w);
  w.crashAfterCreate = true;
  expect(await state.handle(create(C))).toMatchObject({ ok: false, reason: 'internal' });
  w.crash = false;
  w.crashAfterCreate = false;
  w.listBroken = true;
  const before = w.calls.filter((call) => call === 'list').length;
  await state.tick();
  expect(w.calls.filter((call) => call === 'list')).toHaveLength(before + 1);
  expect(await state.handle(op('start', containerId(1)))).toEqual(UNAVAILABLE);
  expect(await state.handle(create(C))).toEqual(UNAVAILABLE);
  w.listBroken = false;
  w.now += GRACE - 1;
  await state.tick();
  expect(w.held.size).toBe(1);
  w.now += 1;
  await state.tick();
  expect(w.held.size).toBe(0);
  expect(record(w).containers.container).toBeNull();
  expect(await state.handle(create(C))).toMatchObject({ ok: true });
});

it('a sweep whose record write fails stays unavailable until a later durable sweep', async () => {
  const w = world();
  const state = await opened(w);
  w.crashAfterCreate = true;
  await state.handle(create(C));
  w.crashAfterCreate = false;
  // The daemon deletion succeeds, but storage is still down.
  await state.tick();
  expect(w.held.size).toBe(0);
  expect(await state.handle(create(C))).toEqual(UNAVAILABLE);
  expect(await state.handle(op('wait', containerId(1)))).toEqual(UNAVAILABLE);
  const listed = w.calls.filter((call) => call === 'list').length;
  w.crash = false;
  await state.tick();
  expect(w.calls.filter((call) => call === 'list')).toHaveLength(listed);
  w.now += GRACE;
  await state.tick();
  expect(await state.handle(create(C))).toMatchObject({ ok: true });
});
