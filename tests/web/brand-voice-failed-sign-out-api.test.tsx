// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
// @database-suite invariant: A mounted questionnaire's newest failed answer persists through the API before sign-out ends its session, with working or absent tab storage.
/* oxlint-disable max-lines-per-function -- each case follows an answer through failure, sign-out and read-back */

import { afterEach, describe, expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import { useClientsWorld } from '../authority/c32-clients-world.ts';
import { freshClient } from '../records/client-record-world.ts';
import { answersOf, clientPerson } from '../records/brand-voice-world.ts';
import { takePendingWrites } from '../../apps/web/src/session/pending-writes.ts';
import { SessionStore } from '../../apps/web/src/session/token.ts';
import { endThenSignOut } from '../../apps/web/src/sign-out.ts';
import {
  FIRST_SECTION,
  LINE,
  card,
  answerSaves,
  openSection,
  openVoice,
  until,
  voiceClient,
  wire,
} from './brand-voice-screen-world.tsx';

useClientsWorld();
afterEach(() => sessionStorage.clear());

describe.skipIf(serverUrl === undefined)(
  'failed questionnaire answers at sign-out through the API',
  () => {
    it.each(['working', 'absent'] as const)(
      'the newest failed answer persists before session.end with %s tab storage',
      async (kind) => {
        const client = await freshClient('Example sign-out client');
        const person = await clientPerson(client.id);
        const storage = kind === 'absent' ? null : sessionStorage;
        const sessions = new SessionStore(storage);
        sessions.set({ portal: null, businessKey: 'alpha', email: 'first@example.test' });
        const on = wire();
        const endedClient = voiceClient(person.token, on);
        const page = await openVoice(client.id, endedClient, '[data-voice-mode]', storage);
        await openSection(page, FIRST_SECTION);
        on.failSaves = true;
        await page.type(`${card(LINE)} input`, 'Older answer');
        await until('the first save fails', () =>
          Boolean(page.host.querySelector(`${card(LINE)} [data-save="failed"]`)),
        );
        await page.type(`${card(LINE)} input`, 'Newest held answer');
        await until('the second save fails', () => answerSaves(on) === 2);
        await until('the newest failure is drawn', () =>
          Boolean(page.host.querySelector(`${card(LINE)} [data-save="failed"]`)),
        );
        expect((await answersOf(client.id, person.token))['answers']).toEqual({});
        const writes = takePendingWrites(endedClient);
        expect(writes).toHaveLength(1);
        sessions.clear();
        await page.unmount();
        on.failSaves = false;
        let recorded = false;
        await endThenSignOut(
          async () => {
            const read = await answersOf(client.id, person.token);
            expect(read['answers']).toMatchObject({ [LINE]: { main: 'Newest held answer' } });
            expect(answerSaves(on)).toBe(3);
            recorded = true;
            const result = await endedClient.mutate('session.end', {});
            expect(result).toMatchObject({ ok: true });
            return result;
          },
          { apiOrigin: '', fetch: () => Promise.resolve(Response.json({ ok: true })) },
          { businessKey: 'alpha' },
          writes,
        );
        expect(recorded).toBe(true);
        expect(sessions.session).toBeNull();
      },
    );
  },
);
