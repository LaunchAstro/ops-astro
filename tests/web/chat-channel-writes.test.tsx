// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { act } from 'react';
import { expect, it, vi } from 'vitest';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { useChannelWrite } from '../../apps/web/src/screens/team/channel-write.ts';
import { mount } from '../surfaces/mount.tsx';

function Form(props: { client: OperationsClient; reader: string; done: (id: string) => void }) {
  const write = useChannelWrite(props.client, props.reader);
  return (
    <>
      <button
        disabled={write.pending}
        onClick={() =>
          write.run('chat.start_group', { name: 'crew', members: [], open: true }, props.done)
        }
      >
        Create
      </button>
      <p>{write.because}</p>
    </>
  );
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const client = (fetch: typeof globalThis.fetch) =>
  new OperationsClient({ origin: '', businessKey: 'alpha', signedIn: true, fetch });

it('an unanswered create keeps its operation id through a client refresh; a refusal lets it go', async () => {
  const ids: unknown[] = [];
  let step = 0;
  const fetch: typeof globalThis.fetch = async (_url, init) => {
    ids.push((JSON.parse(String(init?.body)) as Record<string, unknown>)['operationId']);
    step += 1;
    if (step === 1) return await Promise.reject(new Error('connection lost'));
    if (step === 2)
      return json({ refused: true, code: 'SCOPE_NOT_GRANTED', names: [], fixes: [] }, 403);
    return json({ ok: true, recordId: 'crew', revision: null });
  };
  const done = vi.fn();
  const m = await mount(<Form client={client(fetch)} reader="alpha:me" done={done} />);
  await m.click('button');
  await vi.waitFor(() => expect(m.text()).toContain('connection lost'));
  await m.render(<Form client={client(fetch)} reader="alpha:me" done={done} />);
  await m.click('button');
  await m.click('button');
  expect(ids).toHaveLength(3);
  expect(ids[1], 'the lost answer resends its first id').toBe(ids[0]);
  expect(ids[2], 'after a refusal the same action is a new attempt').not.toBe(ids[1]);
  expect(done).toHaveBeenCalledExactlyOnceWith('crew');
});

it('against a register that replays refusals, the same action after the cause is gone is judged afresh', async () => {
  const stored = new Map<string, Response>();
  const posted: string[] = [];
  let allowed = false;
  const fetch: typeof globalThis.fetch = async (_url, init) => {
    await Promise.resolve();
    const id = String((JSON.parse(String(init?.body)) as Record<string, unknown>)['operationId']);
    const known = stored.get(id);
    if (known !== undefined) return known.clone();
    const first = allowed
      ? json({ ok: true, recordId: 'crew', revision: null })
      : json({ refused: true, code: 'SCOPE_NOT_GRANTED', names: [], fixes: [] }, 403);
    if (allowed) posted.push(id);
    stored.set(id, first.clone());
    return first;
  };
  const done = vi.fn();
  const m = await mount(<Form client={client(fetch)} reader="alpha:me" done={done} />);
  await m.click('button');
  await vi.waitFor(() => {
    expect(stored.size, 'the refusal is stored').toBe(1);
    expect(m.find('button')?.hasAttribute('disabled')).toBe(false);
  });
  expect(done).not.toHaveBeenCalled();
  allowed = true;
  await m.click('button');
  await vi.waitFor(() => expect(done).toHaveBeenCalledExactlyOnceWith('crew'));
  expect(posted, 'posted once').toHaveLength(1);
});

it('a reader switch retires a late successful response and starts with fresh state', async () => {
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
  expect(m.find('button')?.hasAttribute('disabled')).toBe(true);
  await m.render(
    <Form
      client={client(
        async () => await Promise.resolve(json({ ok: true, recordId: 'other', revision: null })),
      )}
      reader="alpha:other"
      done={done}
    />,
  );
  expect(m.find('button')?.hasAttribute('disabled')).toBe(false);
  await act(() => {
    resolve?.(json({ ok: true, recordId: 'old', revision: null }));
  });
  expect(done).not.toHaveBeenCalled();
  await m.click('button');
  expect(done).toHaveBeenCalledExactlyOnceWith('other');
});
