// SPDX-License-Identifier: AGPL-3.0-only
import { act } from 'react';
import { expect } from 'vitest';
import { withReferenceStore } from '../../packages/core-commands/src/index.ts';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { MEDIA_STORE } from '../acceptance/media-envelope.ts';
import { harness } from '../authority/c32-clients-world.ts';
import type { Mounted } from '../surfaces/mount.tsx';

/** Storage is a stand-in; operations reach the real API and its database. */
export function referencesClient(token: string): OperationsClient {
  return new OperationsClient({
    origin: '',
    businessKey: 'alpha',
    signedIn: true,
    fetch: async (input, init) => {
      const headers = new Headers(init?.headers);
      headers.set('authorization', `Bearer ${token}`);
      return await withReferenceStore(MEDIA_STORE, () =>
        harness.world.api.fetch(
          new Request(`http://api.test${String(input)}`, { ...init, headers }),
        ),
      );
    },
  });
}

export const storeFetch: typeof fetch = (input, init) => {
  if (init?.method !== 'PUT' || !(init.body instanceof ArrayBuffer))
    return Promise.reject(new Error('Expected a signed reference part'));
  const bytes = new Uint8Array(init.body);
  const sent = MEDIA_STORE.send('PUT', String(input), bytes);
  return Promise.resolve(new Response(null, { status: sent.status }));
};

export async function chooseReference(page: Mounted, name: string): Promise<void> {
  const input = page.find('input[type="file"]');
  if (!(input instanceof HTMLInputElement)) throw new Error('No reference file input');
  Object.defineProperty(input, 'files', {
    configurable: true,
    value: [new File([`%PDF-1.7\nMade-up ${name}\n%%EOF`], name, { type: 'application/pdf' })],
  });
  await act(() => {
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

export async function pressReference(page: Mounted, scope: string, text: string): Promise<void> {
  const button = page.all(`${scope} button`).find((node) => node.textContent?.trim() === text);
  expect(button, text).toBeInstanceOf(HTMLButtonElement);
  await act(() => {
    (button as HTMLButtonElement).click();
  });
}
