// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// A subtask, a task copy, logged time, a comment, a reply and a review pin
// whose answer was lost, and whose retry gets a refusal that says nothing of it
// (`records/undecided.ts`), is still the same save when pressed again: the
// first may be stored, and a new id would make a second one (#4099 to #4101).
// Any other refusal ends the save, as before. Every name is made up.

import { afterEach, expect, it } from 'vitest';
import {
  OperationsClient,
  type CallResult,
  type WireRefusal,
} from '../../apps/web/src/operations/client.ts';
import { realDuplicate } from '../../apps/web/src/screens/task/client-seam.ts';
import { CommentCustody } from '../../apps/web/src/screens/task/comment-custody.ts';
import { SubtaskList } from '../../apps/web/src/screens/task/Subtasks.tsx';
import { PinForm } from '../../apps/web/src/screens/review/PinForm.tsx';
import { store } from './draft-support.tsx';
import { mount, press, unmountAll } from './perspective-support.tsx';
import { tick } from './task-page-stub.tsx';

afterEach(unmountAll);

type Code = WireRefusal['code'];
const UNDECIDED: readonly Code[] = [
  'QUOTA_EXCEEDED',
  'AUTH_UNKNOWN_LOGIN',
  'AUTH_NO_MEMBERSHIP',
  'AUTH_ACCESS_ENDED',
  'ACTOR_INACTIVE',
  'AUTH_SESSION_EXPIRED',
  'AUTH_SESSION_IDLE',
  'AUTH_SECOND_FACTOR_REQUIRED',
  'AUTH_CROSS_SITE',
  'AUTH_SESSION_MISMATCH',
  'STEP_UP_REQUIRED',
];
const DECIDED: readonly Code[] = ['NOT_FOUND', 'FIELD_VALUE_INVALID', 'OPERATION_ID_REUSED'];
const REFUSALS = [
  ...UNDECIDED.map((code) => ({ code, same: true })),
  ...DECIDED.map((code) => ({ code, same: false })),
];

const TASK = '11111111-1111-4111-8111-11111111111a';
const PARENT = '11111111-1111-4111-8111-11111111111c';
const ignore = (): void => {};

/** Loses the first save, refuses the second with `code`, stores the rest, and notes each id. */
function lostThen(code: Code) {
  const ids: string[] = [];
  const answers: CallResult<unknown>[] = [
    { unavailable: true, because: 'No answer.' },
    { refused: true, code, names: [], fixes: [] },
  ];
  const client = new OperationsClient({
    origin: '',
    businessKey: 'alpha',
    signedIn: true,
    fetch: () => Promise.reject(new Error('nothing reaches the network here')),
  });
  client.mutate = ((_name: string, _body: unknown, options?: { readonly operationId?: string }) => {
    ids.push(options?.operationId ?? 'none');
    const stored = { ok: true, value: { recordId: 'r', revision: 2, detail: {} } };
    return Promise.resolve(answers.shift() ?? stored);
  }) as unknown as typeof client.mutate;
  return { client, ids };
}

function told(ids: readonly string[], same: boolean): void {
  expect(ids).toHaveLength(3);
  expect(ids[0]).not.toBe('none');
  expect(ids[1]).toBe(ids[0]);
  expect(ids[2] === ids[0]).toBe(same);
}

it.each(REFUSALS)(
  'a subtask, lost and then $code: the same save: $same',
  async ({ code, same }) => {
    const { client, ids } = lostThen(code);
    const view = await mount(
      <SubtaskList
        client={client}
        parentId={TASK}
        steps={[]}
        showFinished={false}
        onShowFinished={ignore}
        onChanged={ignore}
      />,
    );
    await view.type('[data-step-add]', 'Call the printer');
    for (let time = 0; time < 3; time += 1) {
      // eslint-disable-next-line no-await-in-loop -- one press after another
      await press(view, '[data-step-add]', 'Enter');
      // eslint-disable-next-line no-await-in-loop -- one act() scope at a time
      await tick();
    }
    told(ids, same);
  },
);

it.each(REFUSALS)(
  'a task copy, lost and then $code: the same save: $same',
  async ({ code, same }) => {
    const { client, ids } = lostThen(code);
    const { send } = realDuplicate(client);
    const request = {
      recordId: TASK,
      client: PARENT,
      title: 'Copy',
      stepNames: [],
      confirmCarried: false,
    };
    await send(request);
    await send(request);
    await send(request);
    told(ids, same);
  },
);

const comment = (parentId: string | null) => ({
  revision: 3,
  body: 'Done on Friday',
  audience: 'internal',
  kind: 'note',
  parentId,
});

it.each(
  REFUSALS.flatMap((each) => [
    { ...each, what: 'comment', parentId: null },
    { ...each, what: 'reply', parentId: PARENT },
  ]),
)('a $what, lost and then $code: the same save: $same', async ({ code, same, parentId }) => {
  const { client, ids } = lostThen(code);
  const custody = new CommentCustody(client, 'alpha:ada', store());
  for (let time = 0; time < 3; time += 1) {
    // As the box sends it: the held attempt while there is one, else a new one.
    const held = custody.snapshot(TASK).pending;
    // eslint-disable-next-line no-await-in-loop -- one press after another
    await custody.post(TASK, held ?? { ...comment(parentId), operationId: crypto.randomUUID() });
  }
  told(ids, same);
});

it('a comment, lost, reloaded and then told too many requests, is still the same save', async () => {
  const { client, ids } = lostThen('QUOTA_EXCEEDED');
  const storage = store();
  const first = new CommentCustody(client, 'alpha:ada', storage);
  await first.post(TASK, { ...comment(null), operationId: crypto.randomUUID() });
  const after = new CommentCustody(client, 'alpha:ada', storage);
  for (let time = 0; time < 2; time += 1) {
    const held = after.snapshot(TASK).pending;
    if (held === null) throw new Error('the attempt was let go');
    // eslint-disable-next-line no-await-in-loop -- one press after another
    await after.post(TASK, held);
  }
  told(ids, true);
  expect(after.snapshot(TASK).pending).toBeNull();
});

it('a first comment told too many requests was never stored, so its box is free again', async () => {
  const { client } = lostThen('QUOTA_EXCEEDED');
  await client.mutate('task.comment', {}, {});
  const custody = new CommentCustody(client, 'alpha:ada', store());
  await custody.post(TASK, { ...comment(null), operationId: crypto.randomUUID() });
  expect(custody.snapshot(TASK)).toMatchObject({ pending: null, uncertain: false });
  expect(custody.snapshot(TASK).failure?.kind).toBe('failed');
});

it.each(REFUSALS)('a pin, lost and then $code: the same save: $same', async ({ code, same }) => {
  const { client, ids } = lostThen(code);
  const view = await mount(
    <PinForm
      client={client}
      revisionId={PARENT}
      width={1480}
      spot={{ x: 10, y: 10, width: 40, height: 40 }}
      onPinned={ignore}
      onCancel={ignore}
    />,
  );
  await view.type('textarea', 'The logo sits too low');
  for (let time = 0; time < 3; time += 1) {
    // eslint-disable-next-line no-await-in-loop -- one press after another
    await view.click('form button[type="submit"]');
    // eslint-disable-next-line no-await-in-loop -- one act() scope at a time
    await tick();
  }
  told(ids, same);
});
