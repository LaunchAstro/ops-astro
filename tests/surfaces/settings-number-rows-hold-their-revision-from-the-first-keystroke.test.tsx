// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// The number and window rows of Settings (the four-eyes amount and the two day
// windows) are saved against the revision the row had when the person began
// typing. A colleague's save made meanwhile, which a reread then shows, meets
// the save as a conflict: it is shown, and the colleague's value is kept until
// someone chooses to write over it. A row nobody else touched saves as before.

import { afterEach, expect, it } from 'vitest';
import { SettingsScreen } from '../../apps/web/src/screens/Settings.tsx';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { mount, type Mounted } from './mount.tsx';
import { tick } from './settings-four-eyes-world.tsx';

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const KEYS = {
  'four-eyes': 'four_eyes_threshold',
  conversation: 'conversation_window_days',
  retention: 'retention_window_days',
} as const;
type Row = keyof typeof KEYS;

const COMMANDS: Record<string, Row> = {
  set_four_eyes_threshold: 'four-eyes',
  set_conversation_window: 'conversation',
  set_retention_window: 'retention',
};

/** One business's settings, each row written only against its own current revision. */
function server() {
  const held: Record<Row, { value: number; revision: number }> = {
    'four-eyes': { value: 500, revision: 3 },
    conversation: { value: 30, revision: 4 },
    retention: { value: 90, revision: 5 },
  };
  const writes: { row: Row; body: Record<string, unknown> }[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    await Promise.resolve();
    const at = String(input);
    if (at.endsWith('/session/capabilities'))
      return json({
        ok: true,
        personId: 'p-ada',
        businessKey: 'alpha',
        grants: [
          { collection: 'settings', action: 'manage' },
          { collection: 'spend', action: 'decide' },
        ],
      });
    if (at.endsWith('/settings/read'))
      return json({
        ok: true,
        settings: (Object.keys(KEYS) as Row[]).map((row) => ({
          key: KEYS[row],
          value: held[row].value,
          valueType: 'number',
          updatedAt: '2026-12-20T05:00:00.000Z',
          updatedByActorId: 'actor-bo',
          revision: held[row].revision,
        })),
      });
    const command = Object.keys(COMMANDS).find((name) => at.endsWith(`/settings/${name}`));
    if (command === undefined) return json({});
    const row = COMMANDS[command] as Row;
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    writes.push({ row, body });
    if (body['expectedRevision'] !== held[row].revision)
      return json({ refused: true, code: 'VERSION_STALE', names: [KEYS[row]], fixes: [] }, 409);
    held[row] = { value: Number(body['value']), revision: held[row].revision + 1 };
    return json({ recordId: row, revision: held[row].revision, detail: held[row] });
  };
  const client = new OperationsClient({ origin: '', businessKey: 'alpha', signedIn: true, fetch });
  /** A colleague's save, in another tab: this screen sees it at its next read. */
  const colleague = (row: Row, value: number) => {
    held[row] = { value, revision: held[row].revision + 1 };
  };
  return { client, held, writes, colleague };
}

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

async function opened(s: ReturnType<typeof server>): Promise<Mounted> {
  const page = await mount(
    <SettingsScreen client={s.client} grantKey="alpha:ada:0" storage={null} />,
  );
  await tick();
  return page;
}

/** A save of the conversation window, which reads the rows again when it lands. */
async function rereadBySaving(page: Mounted): Promise<void> {
  await page.type('#settings-conversation', '14');
  await page.click('[data-settings="save-conversation"]');
  await tick();
}

it.each([
  ['retention', '#settings-retention', '40'],
  ['four-eyes', '#settings-four-eyes', '800'],
] as const)(
  'a %s typed before a colleague saved meets their save as a conflict, theirs kept',
  async (row, input, typed) => {
    const s = server();
    mounted = await opened(s);
    const first = s.held[row].revision;
    await mounted.type(input, typed);
    s.colleague(row, 77);
    await rereadBySaving(mounted);

    await mounted.click(`[data-settings="save-${row}"]`);
    await tick();
    const sent = s.writes.filter((one) => one.row === row);
    expect(sent.map((one) => one.body['expectedRevision'])).toEqual([first]);
    expect(s.held[row].value, "the colleague's value is kept").toBe(77);
    expect(mounted.find('[data-settings="conflict"]'), 'the conflict is shown').not.toBeNull();
  },
);

it('a row nobody else touched saves against the revision it was typed on', async () => {
  const s = server();
  mounted = await opened(s);
  await mounted.type('#settings-retention', '40');
  await rereadBySaving(mounted);
  await mounted.click('[data-settings="save-retention"]');
  await tick();
  expect(s.held.retention.value).toBe(40);
  expect(mounted.find('[data-settings="conflict"]')).toBeNull();
});
