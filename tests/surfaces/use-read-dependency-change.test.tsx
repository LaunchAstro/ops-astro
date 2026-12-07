// SPDX-License-Identifier: AGPL-3.0-only
//
// #2630: a read whose grant or dependencies change (a new session's client, a
// board's scope) renders once before its effect resets it. That render draws
// what the new read opens with: its kept answer when there is one, else a first
// read. It never draws the answer read for the old dependencies, so no frame
// React commits shows one scope's rows under another.

// @vitest-environment jsdom
import { Profiler, type ReactElement } from 'react';
import { act } from 'react';
import { afterEach, expect, it } from 'vitest';
import { useRead } from '../../apps/web/src/data/use-read.ts';
import { KeptReadsContext, useKeptReads } from '../../apps/web/src/data/kept-reads.ts';
import { RecordState } from '../../apps/web/src/views/record-state.tsx';
import type { CallResult } from '../../apps/web/src/operations/client.ts';
import { mount, settle, type Mounted } from './mount.tsx';

interface Rows {
  readonly rows: readonly string[];
}

/** The server: every read waits until the test answers it, by its scope. */
function server() {
  const waiting: { readonly scope: string; readonly answer: (r: CallResult<Rows>) => void }[] = [];
  return {
    run: (scope: string) => () =>
      new Promise<CallResult<Rows>>((answer) => {
        waiting.push({ scope, answer });
      }),
    answer: async (scope: string, ...rows: string[]) => {
      const at = waiting.findIndex((each) => each.scope === scope);
      if (at < 0) throw new Error(`no read of ${scope} is waiting`);
      const [read] = waiting.splice(at, 1);
      await act(() => {
        read?.answer({ ok: true, value: { rows } });
      });
      await settle();
    },
  };
}

type Server = ReturnType<typeof server>;

function Scoped(props: { scope: string; keep: boolean; at: Server }): ReactElement {
  const { state } = useRead<Rows>({
    grantKey: 'alpha:ada@alpha.local:0',
    run: props.at.run(props.scope),
    deps: [props.scope],
    ...(props.keep ? { keep: `rows ${props.scope}` } : {}),
  });
  return (
    <RecordState state={state} subject="rows">
      {(value) => <p>{value.rows.join(',')}</p>}
    </RecordState>
  );
}

function Tab(props: { scope: string; keep: boolean; at: Server; frames: string[] }) {
  const kept = useKeptReads('alpha:ada@alpha.local:0');
  return (
    <KeptReadsContext.Provider value={kept}>
      <Profiler id="tab" onRender={() => props.frames.push(document.body.textContent ?? '')}>
        <Scoped scope={props.scope} keep={props.keep} at={props.at} />
      </Profiler>
    </KeptReadsContext.Provider>
  );
}

const views: Mounted[] = [];
afterEach(async () => {
  await Promise.all(views.splice(0).map((view) => view.unmount()));
});

it('a read whose dependency changes never draws the old dependency’s answer, for one frame', async () => {
  const at = server();
  const frames: string[] = [];
  const view = await mount(<Tab scope="client-a" keep={false} at={at} frames={frames} />);
  views.push(view);
  await at.answer('client-a', 'client-a-row');
  expect(view.text()).toContain('client-a-row');

  const before = frames.length;
  await view.render(<Tab scope="client-b" keep={false} at={at} frames={frames} />);
  const changed = frames.slice(before);
  expect(changed.length).toBeGreaterThan(0);
  expect(changed.filter((frame) => frame.includes('client-a-row'))).toEqual([]);
});

it('a kept read whose dependency changes draws the new dependency’s kept answer from its first frame', async () => {
  const at = server();
  const frames: string[] = [];
  const view = await mount(<Tab scope="client-a" keep at={at} frames={frames} />);
  views.push(view);
  await at.answer('client-a', 'client-a-row');
  await view.render(<Tab scope="client-b" keep at={at} frames={frames} />);
  await at.answer('client-b', 'client-b-row');
  expect(view.text()).toContain('client-b-row');

  // Back to client A, whose read again has not answered: its kept rows, in every frame.
  const before = frames.length;
  await view.render(<Tab scope="client-a" keep at={at} frames={frames} />);
  const back = frames.slice(before);
  expect(back.length).toBeGreaterThan(0);
  expect(back.filter((frame) => !frame.includes('client-a-row'))).toEqual([]);
  expect(back.filter((frame) => frame.includes('client-b-row'))).toEqual([]);
});
