// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
//
// Which operation id a brand voice submit goes under (#3926): the first one while its answer is
// not known, "too busy" included, and a new one once a submit has landed, or a later one may have
// (#3919). The ids belong to one person at one client. The form's own journey is in
// `a-brand-voice-submit-sends-the-answers-on-the-page-once.test.tsx`.

import { act } from 'react';
import { expect, it } from 'vitest';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { useSubmit, useSubmitHold } from '../../apps/web/src/screens/brand-voice/use-submit.ts';
import { mount } from '../surfaces/mount.tsx';
import { json } from './mp-2-1-support.tsx';

type Answer = 'lands' | 'lost' | 'busy' | 'refused' | Promise<void>;
const OWNER = { grantKey: 'alpha:first', clientId: 'client-a' };

const nothing = (): void => {};
const saveAll = async () => await Promise.resolve([]);

const refusal = (code: string, status: number) =>
  json({ refused: true, code, names: [], fixes: ['Not now.'] }, status);

/** The form's submit under one owner; `submit` presses it with these words and this answer. */
async function form() {
  const ids: unknown[] = [];
  let answer: Answer = 'lands';
  const client = new OperationsClient({
    origin: '',
    businessKey: 'alpha',
    signedIn: true,
    fetch: async (_url, init) => {
      ids.push((JSON.parse(String(init?.body)) as Record<string, unknown>)['operationId']);
      const now = answer;
      if (now === 'lost') throw new TypeError('Failed to fetch');
      if (now === 'busy') return refusal('QUOTA_EXCEEDED', 429);
      if (now === 'refused') return refusal('UPLOAD_PENDING', 409);
      if (now !== 'lands') await now;
      return json({ ok: true, recordId: null, revision: null });
    },
  });
  let press: () => void = nothing;
  function Form(props: typeof OWNER & { readonly words: string }) {
    const { clientId, words } = props;
    const submitHold = useSubmitHold(`${props.grantKey}:${clientId}`);
    const answers = { name: { main: words, followup: '', note: '' } };
    press = useSubmit({ client, clientId, reload: nothing, submitHold }, answers, saveAll).submit;
    return null;
  }
  const page = await mount(<Form {...OWNER} words="A" />);
  const submit = async (words: string, next: Answer, owner = OWNER) => {
    answer = next;
    await page.render(<Form {...owner} words={words} />);
    await act(async () => {
      press();
      await new Promise((resolve) => {
        setTimeout(resolve, 0);
      });
    });
    return ids.at(-1);
  };
  return { submit };
}

it('answers changed and then changed back after a landed submit are a new submission', async () => {
  const { submit } = await form();
  const first = await submit('A', 'lost');
  const second = await submit('B', 'lands');
  const third = await submit('A', 'lands');
  expect(new Set([first, second, third]).size).toBe(3);
});

it('answers changed back after two lost submits are a new submission, and the last keeps its id', async () => {
  const { submit } = await form();
  const first = await submit('A', 'lost');
  const second = await submit('B', 'lost');
  const third = await submit('A', 'lost');
  expect(new Set([first, second, third]).size).toBe(3);
  expect(await submit('A', 'lands')).toBe(third);
});

it.each(['busy', 'refused'] as const)(
  'a submit answered "%s" was not stored, so the lost one before it keeps its id',
  async (answer) => {
    const { submit } = await form();
    const first = await submit('A', 'lost');
    await submit('B', answer);
    expect(await submit('A', 'lands')).toBe(first);
  },
);

it('"too busy" keeps the id of a submit whose answer was lost', async () => {
  const { submit } = await form();
  const first = await submit('A', 'lost');
  expect(await submit('A', 'busy')).toBe(first);
  expect(await submit('A', 'lands')).toBe(first);
});

it('any other refusal is an answer: the next press has a new id', async () => {
  const { submit } = await form();
  const first = await submit('A', 'refused');
  expect(await submit('A', 'lands')).not.toBe(first);
});

it('an older submit landing late leaves a newer unanswered one its id', async () => {
  const { submit } = await form();
  let land: () => void = nothing;
  await submit(
    'A',
    new Promise<void>((resolve) => {
      land = resolve;
    }),
  );
  const newer = await submit('B', 'lost');
  await act(async () => {
    land();
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  });
  expect(await submit('B', 'lands')).toBe(newer);
});

it.each([
  { who: 'client', owner: { ...OWNER, clientId: 'client-b' } },
  { who: 'person', owner: { ...OWNER, grantKey: 'alpha:second' } },
])('another $who starts with none', async ({ owner }) => {
  const { submit } = await form();
  const first = await submit('A', 'lost');
  expect(await submit('A', 'lost', owner)).not.toBe(first);
});
