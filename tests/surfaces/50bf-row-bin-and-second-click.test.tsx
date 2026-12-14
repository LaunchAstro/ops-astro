// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// 50bf (Nathan, 14 Dec 2026), on the Tasks screen. The row's bin asks "Delete
// this task?" first and sends nothing until Delete task; Delete task sends
// the existing `task.delete` at the row's revision, then the board says the
// task moved to the bin with Undo. A refusal is said in the server's words
// and the dialog stays open. A reader whose keys are known and hold no
// `task:decide` is offered no bin. A plain click on the task the panel
// already shows goes to its full page by the link; any other row opens in
// the panel after the double-click window, as before.

import { act, type ReactElement } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { Projects } from '../../apps/web/src/screens/Projects.tsx';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { useHeldKeys } from '../../apps/web/src/data/held-keys.ts';
import { mount, settle, type Mounted } from './mount.tsx';

let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
});

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const ONE = '11111111-1111-4111-8111-111111111111';
const TWO = '22222222-2222-4222-8222-222222222222';
const task = (id: string, key: string, revision: number) => ({
  id,
  key,
  title: `Task ${key}`,
  state: { id: 's-1', key: 'active', label: 'Active', machineCategory: 'started' },
  assignee: null,
  due: null,
  priority: null,
  completedAt: null,
  revision,
  rank: { number: null, score: null, calc: 'not ranked: missing ease' },
  stage: null,
  clientSet: false,
  actualMinutes: 0,
  estimateMinutes: null,
  pageLink: null,
  statePosition: 1,
  waitReason: null,
  awaitingDecision: false,
});

const REFUSAL = {
  refused: true,
  code: 'TASK_NOT_DELETABLE',
  names: ['client'],
  fixes: ['This task or a subtask is linked to a client.', 'Complete it instead.'],
};

interface World {
  readonly sent: { readonly url: string; readonly body: Readonly<Record<string, unknown>> }[];
  readonly grants?: readonly string[];
  readonly refuse?: boolean;
}

const server = (world: World): typeof globalThis.fetch =>
  ((url: string, init?: { body?: string }) => {
    const at = String(url);
    if (at.endsWith('/live')) return Promise.resolve(new Response(null, { status: 503 }));
    if (at.endsWith('/inbox/read')) return Promise.resolve(json({ ok: true, inbox: [] }));
    if (at.endsWith('/inbox/count')) return Promise.resolve(json({ ok: true, owed: 0 }));
    if (at.endsWith('session/capabilities')) {
      const grants = (world.grants ?? []).map((key) => {
        const [collection, action] = key.split(':');
        return { collection, action };
      });
      return Promise.resolve(json({ ok: true, grants }));
    }
    const body = JSON.parse(init?.body ?? '{}') as Readonly<Record<string, unknown>>;
    if (at.includes('board')) {
      return Promise.resolve(
        json({
          ok: true,
          tasks: [task(ONE, 'TSK-1', 7), task(TWO, 'TSK-2', 3)],
          changedAt: null,
          viewer: null,
          withheld: 0,
        }),
      );
    }
    if (at.endsWith('person/list')) return Promise.resolve(json({ ok: true, persons: [] }));
    // Writes only: the board's other reads are not what this checks.
    if (/\/task\/(delete|restore)$/u.test(at)) world.sent.push({ url: at, body });
    if (at.endsWith('task/delete') && world.refuse === true) {
      return Promise.resolve(json(REFUSAL, 409));
    }
    return Promise.resolve(
      json({ ok: true, recordId: ONE, revision: 8, detail: { batchId: 'batch-1', deleted: 1 } }),
    );
  }) as unknown as typeof globalThis.fetch;

/** Asks for the keys as the frame does, so the board's answered keys are known. */
function Keys(props: { readonly client: OperationsClient }): null {
  useHeldKeys(props.client, true);
  return null;
}

interface Panel {
  readonly opened: string[];
}

const screen = async (
  world: World,
  showing?: string,
): Promise<{ board: Mounted; panel: Panel }> => {
  const client = new OperationsClient({
    origin: '',
    businessKey: 'alpha',
    signedIn: true,
    fetch: server(world),
    newOperationId: () => 'operation-1',
  });
  const panel: Panel = { opened: [] };
  const host = {
    open: (key: string) => {
      panel.opened.push(key);
    },
    changes: 0,
    ...(showing === undefined ? {} : { showing }),
  };
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1480 });
  const page: ReactElement = (
    <>
      {world.grants === undefined ? null : <Keys client={client} />}
      <Projects navigate={() => {}} client={client} grantKey="alpha:ada" taskPanel={host} />
    </>
  );
  mounted = await mount(page);
  await settleAll();
  return { board: mounted, panel };
};

const settleAll = async (): Promise<void> => {
  for (let i = 0; i < 6; i += 1) {
    // eslint-disable-next-line no-await-in-loop -- each pass flushes the next hop
    await settle();
  }
};

/** The dialog sits on the body, over the page and the dock. */
const press = async (selector: string): Promise<void> => {
  // eslint-disable-next-line require-await -- act's async form flushes the click's effects
  await act(async () => {
    document.querySelector<HTMLElement>(selector)?.click();
  });
};

const BIN = (id: string): string => `tbody tr[data-row="${id}"] [data-route="bin"]`;
const DIALOG = '[role="alertdialog"][data-confirm="delete-task"]';
const NAME = (id: string): string => `tbody tr[data-row="${id}"] a.cbd__nm`;

describe('50bf the row bin asks first, then sends task.delete', () => {
  it('Cancel sends nothing; Delete task sends task.delete at the row revision and offers Undo', async () => {
    const world: World = { sent: [] };
    const { board } = await screen(world);
    await board.click(BIN(ONE));
    const dialog = document.querySelector<HTMLElement>(DIALOG);
    expect(dialog?.textContent).toContain('Delete this task?');
    expect(dialog?.textContent).toContain(
      'It moves to the bin. An owner can restore it from there.',
    );
    // Cancel holds the focus, so Enter alone never deletes.
    expect(document.activeElement?.textContent).toBe('Cancel');
    await press(`${DIALOG} [data-confirm-keep]`);
    expect(document.querySelector(DIALOG)).toBeNull();
    expect(world.sent).toStrictEqual([]);

    await board.click(BIN(ONE));
    await press(`${DIALOG} [data-confirm-delete]`);
    await settleAll();
    expect(world.sent).toStrictEqual([
      {
        url: expect.stringMatching(/\/task\/delete$/u) as unknown as string,
        body: { recordId: ONE, expectedRevision: 7, operationId: 'operation-1' },
      },
    ]);
    expect(document.querySelector(DIALOG)).toBeNull();
    const receipt = board.host.querySelector<HTMLElement>('[data-row-bin-receipt]');
    expect(receipt?.textContent).toContain('1 task moved to the bin.');
    expect(receipt?.querySelector('[data-task-undo]')).not.toBeNull();
  });
});

/** The words of whatever holds the focus. */
const focused = (): string | null | undefined => document.activeElement?.textContent;

/** Tab or Shift+Tab pressed on whatever holds the focus. */
const tab = async (shiftKey = false): Promise<void> => {
  // eslint-disable-next-line require-await -- act's async form flushes the key's effects
  await act(async () => {
    document.activeElement?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Tab', shiftKey, bubbles: true, cancelable: true }),
    );
  });
};

// S3282-1: the dialog says aria-modal, so it is modal.
describe('50bf the row bin dialog is modal', () => {
  it('keeps Tab and Shift+Tab on its buttons, makes the page inert, and gives focus back on close', async () => {
    const { board } = await screen({ sent: [] });
    const bin = board.host.querySelector<HTMLElement>(BIN(ONE));
    bin?.focus();
    await board.click(BIN(ONE));
    expect(focused()).toBe('Cancel');
    await tab();
    expect(focused()).toBe('Delete task');
    await tab();
    expect(focused()).toBe('Cancel');
    await tab(true);
    expect(focused()).toBe('Delete task');
    // The board (and anything else on the page) cannot be reached behind it.
    expect(board.host.closest('[inert]')).not.toBeNull();
    await press(`${DIALOG} [data-confirm-keep]`);
    expect(board.host.closest('[inert]')).toBeNull();
    expect(document.activeElement).toBe(bin);
  });
});

describe('50bf the row bin keeps the existing task.delete rules', () => {
  it('a refusal is said in the server words and the dialog stays open', async () => {
    const world: World = { sent: [], refuse: true };
    const { board } = await screen(world);
    await board.click(BIN(TWO));
    await press(`${DIALOG} [data-confirm-delete]`);
    await settleAll();
    expect(world.sent.map((each) => each.body)).toStrictEqual([
      { recordId: TWO, expectedRevision: 3, operationId: 'operation-1' },
    ]);
    const refused = document.querySelector<HTMLElement>(`${DIALOG} [data-task-delete-refused]`);
    expect(refused?.textContent).toContain('linked to a client');
    expect(board.host.querySelector('[data-row-bin-receipt]')).toBeNull();
  });

  it('offers no bin to a reader whose keys hold no task:decide, and one to a reader who holds it', async () => {
    const { board } = await screen({ sent: [], grants: ['task:read', 'task:write'] });
    expect(board.host.querySelector(BIN(ONE))).toBeNull();
    await mounted?.unmount();
    const decider = await screen({ sent: [], grants: ['task:read', 'task:decide'] });
    expect(decider.board.host.querySelector(BIN(ONE))).not.toBeNull();
  });
});

/** A plain click on a row's name, handed back so its default can be read. */
const clickName = async (board: Mounted, id: string): Promise<MouseEvent> => {
  const click = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
  // eslint-disable-next-line require-await -- act's async form flushes the event's effects
  await act(async () => {
    board.host.querySelector(NAME(id))?.dispatchEvent(click);
  });
  return click;
};

describe('50bf a second click on the task open in the panel goes to its full page', () => {
  it('follows the link for the task the panel shows, and opens any other row in the panel', async () => {
    const { board, panel } = await screen({ sent: [] }, 'TSK-1');
    const click = await clickName(board, ONE);
    // Not prevented: the frame follows the link to the full page in the app.
    expect(click.defaultPrevented).toBe(false);
    expect(board.host.querySelector(NAME(ONE))?.getAttribute('href')).toBe('/task/TSK-1');

    const other = await clickName(board, TWO);
    expect(other.defaultPrevented).toBe(true);
    await act(async () => {
      await new Promise((resolve) => {
        setTimeout(resolve, 600);
      });
    });
    expect(panel.opened).toStrictEqual(['TSK-2']);
  });
});
