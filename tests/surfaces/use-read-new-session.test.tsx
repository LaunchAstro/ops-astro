// SPDX-License-Identifier: AGPL-3.0-only
//
// #2634: a new provider session is a new reader for every read, a read whose
// dependencies name no client included. When only the session changed (the
// same grant key, so the same person and business, and the same dependencies)
// the read starts again for it as a reread does: its last answer stays drawn
// as `previous` on a page that keeps it, and the new session's answer replaces
// it. A grant or dependency that changed with the session carries nothing, the
// carried answer is never kept for the new session, it reads as a reread (not
// a first read) in every frame, and a denial drops it.

// @vitest-environment jsdom
import { act, Profiler, type ReactElement } from 'react';
import { afterEach, expect, it } from 'vitest';
import { opensRead, useRead } from '../../apps/web/src/data/use-read.ts';
import { KeptReads, KeptReadsContext, useKeptReads } from '../../apps/web/src/data/kept-reads.ts';
import { RecordState } from '../../apps/web/src/views/record-state.tsx';
import type { CallResult } from '../../apps/web/src/operations/client.ts';
import { mount, settle, type Mounted } from './mount.tsx';

interface Rows {
  readonly rows: readonly string[];
}

const ADA = 'alpha:ada@alpha.local:0';
const MIA = 'alpha:mia@alpha.local:0';

/** The server: every read waits until the test answers the oldest one. */
function server() {
  const waiting: ((result: CallResult<Rows>) => void)[] = [];
  return {
    run: () =>
      new Promise<CallResult<Rows>>((answer) => {
        waiting.push(answer);
      }),
    answer: async (result: CallResult<Rows>) => {
      const next = waiting.shift();
      if (next === undefined) throw new Error('no read is waiting');
      await act(() => {
        next(result);
      });
      await settle();
    },
    get waiting() {
      return waiting.length;
    },
  };
}
const rows = (...each: string[]): CallResult<Rows> => ({ ok: true, value: { rows: each } });
const DENIED: CallResult<Rows> = { refused: true, code: 'SCOPE_NOT_GRANTED', names: [], fixes: [] };

type Server = ReturnType<typeof server>;
interface Seen {
  readonly frames: string[];
  store: KeptReads | null;
}

function Reader(props: { grantKey: string; scope: string; at: Server }): ReactElement {
  const { state } = useRead<Rows>({
    grantKey: props.grantKey,
    run: props.at.run,
    deps: [props.scope],
    keep: `rows ${props.scope}`,
  });
  return (
    <>
      <i>{opensRead(state) ? 'opens a read' : 'reads again'}</i>
      <RecordState state={state} subject="rows" keep>
        {(value) => <p>{value.rows.join(',')}</p>}
      </RecordState>
    </>
  );
}

/** The app shell's part: one kept store per grant key and provider session. */
function Tab(props: {
  grantKey: string;
  session: string;
  scope: string;
  at: Server;
  seen: Seen;
}): ReactElement {
  const kept = useKeptReads(props.grantKey, props.session);
  props.seen.store = kept;
  return (
    <KeptReadsContext.Provider value={kept}>
      <Profiler id="tab" onRender={() => props.seen.frames.push(document.body.textContent ?? '')}>
        <Reader grantKey={props.grantKey} scope={props.scope} at={props.at} />
      </Profiler>
    </KeptReadsContext.Provider>
  );
}

const views: Mounted[] = [];
afterEach(async () => {
  await Promise.all(views.splice(0).map((view) => view.unmount()));
});

/** Ada in `sid-old` with client A's rows answered. */
async function answered() {
  const at = server();
  const seen: Seen = { frames: [], store: null };
  const tab = (grantKey: string, session: string, scope: string) => (
    <Tab grantKey={grantKey} session={session} scope={scope} at={at} seen={seen} />
  );
  const view = await mount(tab(ADA, 'sid-old', 'client-a'));
  views.push(view);
  await at.answer(rows('earlier-session-row'));
  expect(view.text()).toContain('earlier-session-row');
  return { at, seen, view, tab };
}

it('a new session alone reads again, keeping the last answer drawn until the new one lands', async () => {
  const { at, seen, view, tab } = await answered();
  const before = seen.frames.length;
  await view.render(tab(ADA, 'sid-new', 'client-a'));
  // Read again for the new session; a page that keeps its answer stays drawn meanwhile.
  expect(at.waiting).toBe(1);
  expect(seen.frames.slice(before).every((frame) => frame.includes('earlier-session-row'))).toBe(
    true,
  );
  // The carried answer is the earlier session's: nothing of it is kept for the new one.
  expect(seen.store?.kept(ADA, 'rows client-a')).toBeNull();

  const landed = seen.frames.length;
  await at.answer(rows('new-session-row'));
  expect(seen.frames.slice(landed).some((frame) => frame.includes('earlier-session-row'))).toBe(
    false,
  );
  expect(view.text()).toContain('new-session-row');
  expect(seen.store?.kept(ADA, 'rows client-a')).not.toBeNull();
});

it('the carried answer reads as a reread in every frame, as the render before the effect drew it', async () => {
  const { at, seen, view, tab } = await answered();
  const before = seen.frames.length;
  await view.render(tab(ADA, 'sid-new', 'client-a'));
  const carried = seen.frames.slice(before);
  expect(carried.length).toBeGreaterThan(1);
  expect(carried.filter((frame) => !frame.includes('reads again'))).toEqual([]);
  await at.answer(rows('new-session-row'));
});

it('a new session whose read is refused drops the carried answer', async () => {
  const { at, view, tab } = await answered();
  await view.render(tab(ADA, 'sid-new', 'client-a'));
  await at.answer(DENIED);
  expect(view.text()).not.toContain('earlier-session-row');
});

it('a new session with another scope carries nothing of the old scope, for one frame', async () => {
  const { seen, view, tab } = await answered();
  const before = seen.frames.length;
  await view.render(tab(ADA, 'sid-new', 'client-b'));
  expect(seen.frames.slice(before).some((frame) => frame.includes('earlier-session-row'))).toBe(
    false,
  );
});

it('another person in a new session carries nothing of the first, for one frame', async () => {
  const { seen, view, tab } = await answered();
  const before = seen.frames.length;
  await view.render(tab(MIA, 'sid-new', 'client-a'));
  expect(seen.frames.slice(before).some((frame) => frame.includes('earlier-session-row'))).toBe(
    false,
  );
});
