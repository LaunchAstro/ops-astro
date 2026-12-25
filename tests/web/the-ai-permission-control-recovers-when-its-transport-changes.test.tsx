// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
//
// The client AI permission control while a save is out and the operations
// client is replaced within the same session (the same grant and client). The
// old answer is not shown, and the control does not stay disabled: its intent
// stays with its operation id, and Retry sends that id again, so the server's
// register replays the first request and keeps one receipt. A changed grant
// still drops the old answer and its notice (`client-ai-permission.test.tsx`).

import { act } from 'react';
import { expect, it } from 'vitest';
import { AiPermission } from '../../apps/web/src/screens/brand-voice/AiPermission.tsx';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { mount, settle } from '../surfaces/mount.tsx';
import { json } from './mp-2-1-support.tsx';

const CLIENT = '7a3c1f0e-0000-4000-8000-0000000002c1';
const RETRY = 'button:not([role="switch"])';

/** The client's AI permission as the server reads it. */
const permissionOf = (enabled: boolean) => ({
  clientId: CLIENT,
  modelEgress: enabled,
  providers: enabled ? ['claude', 'chatgpt'] : [],
  handlesHealth: false,
  noAgentEdits: false,
  archived: false,
  canChange: true,
  requests: [],
});

/** One server behind any number of clients: each operation id applies once and replays after. */
function server() {
  let enabled = false;
  const receipts = new Map<string, Response>();
  const writes: Record<string, unknown>[] = [];
  let hold: Promise<void> | null = null;
  const fetch: typeof globalThis.fetch = async (url, init) => {
    if (String(url).endsWith('/client/ai_permission'))
      return json({ ok: true, permission: permissionOf(enabled) });
    if (!String(url).endsWith('/client/set_ai_permission')) return json({}, 404);
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    writes.push(body);
    const id = String(body['operationId']);
    const known = receipts.get(id);
    if (known === undefined) {
      enabled = body['enabled'] === true;
      receipts.set(id, json({ ok: true, outcome: 'applied', detail: {} }));
    }
    const gate = hold;
    if (gate !== null) await gate;
    return (receipts.get(id) as Response).clone();
  };
  const client = () =>
    new OperationsClient({
      origin: 'http://api.test',
      businessKey: 'alpha',
      signedIn: true,
      fetch,
    });
  return {
    client,
    writes,
    receipts: () => receipts.size,
    holdWrites: (gate: Promise<void>) => {
      hold = gate;
    },
    release: () => {
      hold = null;
    },
  };
}

const view = (client: OperationsClient) => (
  <AiPermission client={client} clientId={CLIENT} grantKey="alpha:client" />
);

it('a save out while the transport changes recovers to Retry with its first id and one receipt', async () => {
  const api = server();
  const first = api.client();
  const page = await mount(view(first));
  await settle();
  let finish!: () => void;
  api.holdWrites(
    new Promise<void>((resolve) => {
      finish = resolve;
    }),
  );
  await page.click('[role="switch"]');
  expect(api.writes, 'setup: the save is out').toHaveLength(1);

  await page.render(view(api.client()));
  await settle();
  api.release();
  await act(() => {
    finish();
  });
  await settle();

  expect(page.text(), 'the old answer is not shown').not.toContain('Your choice is saved.');
  expect(page.text(), 'the control is not stuck: Retry is offered').toContain(
    'Retry saving choice',
  );
  await page.click(RETRY);
  await settle();

  expect(api.writes).toHaveLength(2);
  expect(api.writes[1]?.['operationId']).toBe(api.writes[0]?.['operationId']);
  expect(api.receipts(), 'one request receipt').toBe(1);
  expect(page.find('[role="status"]')?.textContent).toBe('Your choice is saved.');
  expect(page.text()).toContain('AI use is on.');
  expect((page.find('[role="switch"]') as HTMLButtonElement).disabled).toBe(false);
});
