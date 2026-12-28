// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// The two on/off rows of Settings, client sign-off and single-operator mode,
// start their control at the value `settings.read` answered. A person who sees
// "The business holds: on" and presses Save without touching the control
// writes on, not off. A change a person made is theirs until a read shows it
// written, and it is dropped when the screen moves to another business.

import { afterEach, describe, expect, it } from 'vitest';
import { SettingsScreen } from '../../apps/web/src/screens/Settings.tsx';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { mount, type Mounted } from './mount.tsx';
import { fourEyesWorld, tick } from './settings-four-eyes-world.tsx';

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

interface Held {
  signOff: boolean;
  singleOperator: boolean;
  revision: number;
}

interface Write {
  readonly business: string;
  readonly command: string;
  readonly body: Record<string, unknown>;
}

const rows = (held: Held): Record<string, unknown>[] => [
  {
    key: 'client_sign_off_required',
    value: held.signOff,
    valueType: 'boolean',
    updatedAt: '2026-12-20T05:00:00.000Z',
    updatedByActorId: 'actor-ada',
    revision: held.revision,
  },
  {
    key: 'single_operator_mode',
    value: held.singleOperator,
    valueType: 'boolean',
    updatedAt: '2026-12-20T05:00:00.000Z',
    updatedByActorId: 'actor-ada',
    revision: held.revision,
  },
];

/** Two businesses, each holding both settings on, and every write either is sent. */
function world() {
  const legacy = fourEyesWorld({ value: 500, revision: 7 });
  const held: Record<string, Held> = {
    alpha: { signOff: true, singleOperator: true, revision: 4 },
    beta: { signOff: true, singleOperator: true, revision: 9 },
  };
  const writes: Write[] = [];
  const client = (business: string): OperationsClient => {
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const at = input instanceof Request ? input.url : String(input);
      if (at.endsWith('/session/capabilities')) {
        return json({
          ok: true,
          personId: 'p-ada',
          businessKey: business,
          grants: [{ collection: 'settings', action: 'manage' }],
        });
      }
      const state = held[business];
      if (state === undefined) throw new Error(`No business ${business}`);
      if (at.endsWith('/settings/read')) return json({ ok: true, settings: rows(state) });
      const command = at.endsWith('/settings/set_client_sign_off')
        ? 'set_client_sign_off'
        : at.endsWith('/settings/set_single_operator')
          ? 'set_single_operator'
          : null;
      if (command !== null) {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        writes.push({ business, command, body });
        state.revision += 1;
        return json({
          recordId: command,
          revision: state.revision,
          detail: { value: body['value'], revision: state.revision },
        });
      }
      return await legacy.fetch(input, init);
    };
    return new OperationsClient({ origin: '', businessKey: business, signedIn: true, fetch });
  };
  const screen = (business: string) => (
    <SettingsScreen client={client(business)} grantKey={`${business}:ada:0`} storage={null} />
  );
  return { writes, screen };
}

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const pressed = (page: Mounted, selector: string): string | null =>
  page.host.querySelector(selector)?.getAttribute('aria-pressed') ?? null;

describe('the on/off rows of Settings', () => {
  it('client sign-off starts at the held value, so Save untouched writes on', async () => {
    const { writes, screen } = world();
    mounted = await mount(screen('alpha'));
    await tick();
    expect(pressed(mounted, '#settings-sign-off')).toBe('true');
    await mounted.click('[data-settings="save-sign-off"]');
    await tick();
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({ command: 'set_client_sign_off', body: { value: true } });
  });

  it('single-operator mode starts at the held value, so Save untouched writes on', async () => {
    const { writes, screen } = world();
    mounted = await mount(screen('alpha'));
    await tick();
    expect(pressed(mounted, '#settings-single-operator')).toBe('true');
    await mounted.click('[data-settings="save-single-operator"]');
    await tick();
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({ command: 'set_single_operator', body: { value: true } });
  });

  it('a change made for one business is dropped when the screen moves to another', async () => {
    const { writes, screen } = world();
    mounted = await mount(screen('alpha'));
    await tick();
    // Off, proposed for alpha and never saved.
    await mounted.click('[data-set="sign-off"] .segmented__opt:not(#settings-sign-off)');
    await tick();
    expect(pressed(mounted, '#settings-sign-off')).toBe('false');
    await mounted.render(screen('beta'));
    await tick();
    expect(pressed(mounted, '#settings-sign-off')).toBe('true');
    await mounted.click('[data-settings="save-sign-off"]');
    await tick();
    expect(writes).toEqual([
      expect.objectContaining({ business: 'beta', command: 'set_client_sign_off' }),
    ]);
    expect(writes[0]?.body['value']).toBe(true);
  });
});
