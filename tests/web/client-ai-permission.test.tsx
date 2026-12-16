// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom

import { act } from 'react';
import { describe, expect, it } from 'vitest';
import { AiPermission } from '../../apps/web/src/screens/brand-voice/AiPermission.tsx';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { mount, settle } from '../surfaces/mount.tsx';
import { json } from './mp-2-1-support.tsx';

const CLIENT = '7a3c1f0e-0000-4000-8000-0000000002c1';
const LABEL = "Let Agency Astro's AI agents work with my answers, files and voice pack";

function stand(
  options: { readonly write?: () => Promise<Response>; readonly canChange?: boolean } = {},
) {
  const writes: Record<string, unknown>[] = [];
  let enabled = false;
  const client = new OperationsClient({
    origin: 'http://api.test',
    businessKey: 'alpha',
    signedIn: true,
    fetch: async (url, init) => {
      if (String(url).endsWith('/client/ai_permission'))
        return json({
          ok: true,
          permission: {
            clientId: CLIENT,
            modelEgress: enabled,
            providers: enabled ? ['claude', 'chatgpt'] : [],
            handlesHealth: false,
            noAgentEdits: false,
            archived: false,
            canChange: options.canChange ?? true,
            requests: [],
          },
        });
      if (!String(url).endsWith('/client/set_ai_permission')) return json({}, 404);
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      writes.push(body);
      if (options.write !== undefined) return await options.write();
      enabled = body['enabled'] === true;
      return json({ ok: true, outcome: 'applied', detail: {} });
    },
  });
  return { client, writes };
}

const view = (client: OperationsClient, grantKey = 'alpha:client') => (
  <AiPermission client={client} clientId={CLIENT} grantKey={grantKey} />
);

async function saveChoice(): Promise<void> {
  const api = stand();
  const page = await mount(view(api.client));
  await settle();
  expect(page.find('[role="switch"]')?.getAttribute('aria-label')).toBe(LABEL);
  expect(page.find('a')?.getAttribute('href')).toBe(
    'https://voice.agencyastro.com/ai-services-policy',
  );
  expect(page.text()).toContain('AI use is off.');
  await page.click('[role="switch"]');
  await settle();
  expect(page.find('[role="status"]')?.textContent).toBe('Your choice is saved.');
  expect(page.text()).toContain('AI use is on.');
  await page.click('[role="switch"]');
  await settle();
  expect(page.text()).toContain('AI use is off.');
  expect(api.writes.map((body) => body['enabled'])).toEqual([true, false]);
  expect(api.writes.every((body) => !('providers' in body))).toBe(true);
}

async function retainRefusal(fixes: readonly string[] | undefined, message: string): Promise<void> {
  const api = stand({
    write: () =>
      Promise.resolve(
        json({ refused: true, code: 'PROVIDER_NOT_ASSESSED', names: [], fixes }, 409),
      ),
  });
  const page = await mount(view(api.client));
  await settle();
  await page.click('[role="switch"]');
  await settle();
  expect(page.find('[role="status"]')?.textContent).toBe(message);
  expect(page.text()).not.toContain('PROVIDER_NOT_ASSESSED');
  expect(page.text()).not.toContain('Retry saving choice');
  expect(page.find('[role="switch"]')?.getAttribute('aria-checked')).toBe('false');
}

async function retryLostChoice(): Promise<void> {
  const api = stand({
    write: () => Promise.reject(new TypeError('Failed to fetch')),
  });
  const page = await mount(view(api.client));
  await settle();
  await page.click('[role="switch"]');
  await settle();
  expect(page.find('[role="status"]')?.textContent).toBe('Failed to fetch');
  expect(page.text()).toContain('Retry saving choice');
  expect((page.find('[role="switch"]') as HTMLButtonElement).disabled).toBe(true);
  await page.click('button:not([role="switch"])');
  await settle();
  expect(api.writes).toHaveLength(2);
  expect(api.writes[1]).toEqual(api.writes[0]);
}

async function retireOldSession(): Promise<void> {
  let finish: ((value: Response) => void) | undefined;
  const old = stand({
    write: () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  });
  const next = stand({ canChange: false });
  const page = await mount(view(old.client));
  await settle();
  await page.click('[role="switch"]');
  await page.click('[role="switch"]');
  expect(old.writes).toHaveLength(1);
  await page.render(view(next.client, 'alpha:teammate'));
  await settle();
  await act(() => {
    finish?.(json({ ok: true, outcome: 'applied', detail: {} }));
  });
  expect(page.find('[role="switch"]')).toBeNull();
  expect(page.text()).not.toContain('Your choice is saved.');
  expect(page.text()).toContain('AI use is off.');
  expect(next.writes).toHaveLength(0);
}

describe('the client AI permission control', () => {
  it(
    'uses the exact choice label, links the policy and shows the saved state after each request',
    saveChoice,
  );
  it('keeps a refused request in plain words after re-reading the unchanged state', () => {
    const fix =
      'This request cannot turn AI use on until the team has assessed each AI service. Your request is recorded.';
    return retainRefusal([fix], fix);
  });
  it('shows every fix in the order the server gave them', () =>
    retainRefusal(
      ['AI use is still off.', 'Please contact the team.'],
      'AI use is still off. Please contact the team.',
    ));
  it.each([{ fixes: [] }, { fixes: ['   '] }, { fixes: undefined }])(
    'says the choice was not applied when a refusal has no explanation ($fixes)',
    ({ fixes }) => retainRefusal(fixes, 'We could not apply your choice.'),
  );
  it(
    'retries a lost answer with the same operation, without allowing a second intent',
    retryLostChoice,
  );
  it(
    'does not carry an in-flight answer or choice into another person’s session',
    retireOldSession,
  );
});
