// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { act } from 'react';
import { expect, it, vi } from 'vitest';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { useChannelWrite } from '../../apps/web/src/screens/team/channel-write.ts';
import { mount } from '../surfaces/mount.tsx';

function Form(props: { client: OperationsClient; reader: string; done: (id: string) => void }) {
  const write = useChannelWrite(props.client, props.reader);
  const send = (present: boolean) =>
    write.run(
      'chat.react',
      { messageId: 'message', emoji: '👍', present },
      props.done,
      'message:👍',
    );
  return (
    <>
      <button disabled={write.pending} onClick={() => send(true)}>
        Add
      </button>
      <button disabled={write.pending} onClick={() => send(false)}>
        Remove
      </button>
      <p>{write.because}</p>
    </>
  );
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const client = (fetch: typeof globalThis.fetch) =>
  new OperationsClient({ origin: '', businessKey: 'alpha', signedIn: true, fetch });

it('an unanswered add keeps its id through a refusal and client refresh, while opposite intent gets a fresh id', async () => {
  const bodies: { operationId: string; present: boolean }[] = [];
  const fetch: typeof globalThis.fetch = async (_url, init) => {
    bodies.push(JSON.parse(String(init?.body)) as { operationId: string; present: boolean });
    if (bodies.length === 1) throw new Error('connection lost');
    if (bodies.length === 2)
      return await Promise.resolve(
        json({ refused: true, code: 'SCOPE_NOT_GRANTED', names: [], fixes: [] }, 403),
      );
    return await Promise.resolve(json({ ok: true, recordId: 'conversation', revision: null }));
  };
  const done = vi.fn();
  const m = await mount(<Form client={client(fetch)} reader="alpha:me" done={done} />);
  await m.click('button');
  await vi.waitFor(() => expect(m.text()).toContain('connection lost'));
  await m.render(<Form client={client(fetch)} reader="alpha:me" done={done} />);
  await m.click('button');
  expect(bodies[1]?.operationId).toBe(bodies[0]?.operationId);
  await m.click('button:nth-child(2)');
  await m.click('button');
  expect(bodies.map((body) => body.present)).toEqual([true, true, false, true]);
  expect(
    new Set([bodies[0]?.operationId, bodies[2]?.operationId, bodies[3]?.operationId]).size,
  ).toBe(3);
});

it('a late reaction response cannot update the next reader or invoke their refresh', async () => {
  let resolve: ((answer: Response) => void) | undefined;
  const slow = client(
    async () =>
      await new Promise<Response>((yes) => {
        resolve = yes;
      }),
  );
  const done = vi.fn();
  const m = await mount(<Form client={slow} reader="alpha:me" done={done} />);
  await m.click('button');
  await m.render(
    <Form
      client={client(
        async () => await Promise.resolve(json({ ok: true, recordId: 'new', revision: null })),
      )}
      reader="alpha:other"
      done={done}
    />,
  );
  await act(() => {
    resolve?.(json({ ok: true, recordId: 'old', revision: null }));
  });
  expect(done).not.toHaveBeenCalled();
  expect(m.find('button')?.hasAttribute('disabled')).toBe(false);
});
