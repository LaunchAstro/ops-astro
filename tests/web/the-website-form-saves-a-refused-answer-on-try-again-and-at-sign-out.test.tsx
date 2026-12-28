// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
//
// The website form against a stand-in of the operation register: a known
// operation id is answered with what it first answered, a refusal included.
// A refused answer keeps its words but lets its id go, so Try again, once the
// cause is gone, is a new save that lands; the same holds for Submit. A lost
// answer keeps its first id, so the retry replays it. An answer typed inside
// the save delay before sign-out is handed over and sent.

import { act, type ReactElement } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { takePendingWrites } from '../../apps/web/src/session/pending-writes.ts';
import {
  useWebsiteSaves,
  type WebsiteSaves,
} from '../../apps/web/src/screens/website-onboarding/use-website-saves.ts';
import { useWebsiteActions } from '../../apps/web/src/screens/website-onboarding/use-website-actions.ts';
import { mount } from '../surfaces/mount.tsx';

vi.mock('../../packages/core-records/src/voice/website-rules.ts', () => ({
  websiteReadiness: () => ({ ready: true }),
}));

const answer = (main: string) => ({ main, followup: '', note: '' });
afterEach(() => sessionStorage.clear());

type Mode = 'refuse' | 'lose' | 'save';

/** The register: each operation id answers what it first answered; `mode` decides a new one. */
function register() {
  const sent: Record<string, unknown>[] = [];
  const stored = new Map<string, Response>();
  const state = { mode: 'save' as Mode };
  const client = new OperationsClient({
    origin: '',
    businessKey: 'alpha',
    signedIn: true,
    fetch: async (input, init) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      sent.push({ ...body, path: String(input) });
      await Promise.resolve();
      const id = String(body['operationId']);
      const known = stored.get(id);
      if (known !== undefined) return known.clone();
      if (state.mode === 'lose') throw new TypeError('offline');
      const first =
        state.mode === 'refuse'
          ? Response.json(
              { refused: true, code: 'TRANSITION_NOT_PERMITTED', names: [], fixes: [] },
              { status: 409 },
            )
          : Response.json({ ok: true, detail: {} });
      stored.set(id, first.clone());
      return first;
    },
  });
  return { client, sent, state };
}

type World = ReturnType<typeof register>;

async function formOn(w: World) {
  let saves: WebsiteSaves | undefined;
  let actions: ReturnType<typeof useWebsiteActions> | undefined;
  function Form(): ReactElement {
    saves = useWebsiteSaves({
      client: w.client,
      grantKey: 'alpha:reader-one',
      clientId: 'client-a',
      version: 'v1',
      storage: sessionStorage,
      enabled: true,
    });
    actions = useWebsiteActions({
      client: w.client,
      clientId: 'client-a',
      version: 'v1',
      answers: saves.drafts,
      writable: true,
      current: () => true,
      flush: saves.flush,
      undecided: saves.undecided,
      reload: () => {},
    });
    return <p>{JSON.stringify(saves.drafts)}</p>;
  }
  await mount(<Form />);
  return { saves: () => saves!, actions: () => actions! };
}

const on = (w: World, path: string) => w.sent.filter((one) => String(one['path']).endsWith(path));
const answers = (w: World) => on(w, '/questionnaire/answer');
const submits = (w: World) => on(w, '/questionnaire/submit');

async function flushed(saves: () => WebsiteSaves): Promise<boolean> {
  let saved = false;
  await act(async () => {
    saved = await saves().flush();
  });
  return saved;
}

it('a refused answer, tried again once the cause is gone, saves under a new id', async () => {
  const w = register();
  const { saves } = await formOn(w);
  w.state.mode = 'refuse';
  await act(() => {
    saves().edit('one', answer('First words'));
  });
  expect(await flushed(saves)).toBe(false);
  expect(saves().failed.has('one')).toBe(true);

  w.state.mode = 'save';
  expect(await flushed(saves)).toBe(true);
  const sent = answers(w);
  expect(sent).toHaveLength(2);
  expect(sent[1]?.['operationId']).not.toBe(sent[0]?.['operationId']);
  expect(saves().pending).toBe(false);
});

it('a lost answer resends its first id', async () => {
  const w = register();
  const { saves } = await formOn(w);
  w.state.mode = 'lose';
  await act(() => {
    saves().edit('one', answer('First words'));
  });
  expect(await flushed(saves)).toBe(false);

  w.state.mode = 'save';
  expect(await flushed(saves)).toBe(true);
  const sent = answers(w);
  expect(sent.length).toBeGreaterThanOrEqual(2);
  expect(new Set(sent.map((one) => one['operationId'])).size).toBe(1);
});

it('a refused Submit, pressed again once the cause is gone, goes under a new id', async () => {
  const w = register();
  const { actions } = await formOn(w);
  w.state.mode = 'refuse';
  await act(async () => {
    actions().submit();
    await Promise.resolve();
  });
  await act(async () => {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
  });
  w.state.mode = 'save';
  await act(async () => {
    actions().submit();
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
  });
  const sent = submits(w);
  expect(sent).toHaveLength(2);
  expect(sent[1]?.['operationId']).not.toBe(sent[0]?.['operationId']);
  expect(actions().failure).toBeNull();
});

it('an answer typed inside the save delay before sign-out is sent', async () => {
  const w = register();
  const { saves } = await formOn(w);
  await act(() => {
    saves().edit('one', answer('Typed just before sign-out'));
  });
  expect(answers(w), 'setup: still inside the save delay').toHaveLength(0);

  const writes = takePendingWrites(w.client);
  expect(writes).toHaveLength(1);
  await act(async () => {
    await writes[0]?.(new AbortController().signal);
  });
  expect(answers(w).map((one) => (one['value'] as { main: string }).main)).toEqual([
    'Typed just before sign-out',
  ]);
});
