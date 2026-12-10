// SPDX-License-Identifier: AGPL-3.0-only
import { expect, it } from 'vitest';
import { SessionStore } from '../../apps/web/src/session/token.ts';

it('removes the reference note drafts of each departing business and at sign-out', () => {
  const data = new Map<string, string>();
  const storage = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
    removeItem: (key: string) => {
      data.delete(key);
    },
  };
  const sessions = new SessionStore(storage);
  sessions.set({ businessKey: 'alpha', email: 'made-up@example.test', portal: null });
  storage.setItem('ops-astro.reference-drafts.alpha', JSON.stringify({ draft: 'Made-up note' }));
  sessions.set({ businessKey: 'bravo', email: 'made-up@example.test', portal: null });
  expect(storage.getItem('ops-astro.reference-drafts.alpha')).toBeNull();
  storage.setItem('ops-astro.reference-drafts.bravo', JSON.stringify({ draft: 'Another note' }));
  sessions.clear();
  expect(storage.getItem('ops-astro.reference-drafts.bravo')).toBeNull();
});
