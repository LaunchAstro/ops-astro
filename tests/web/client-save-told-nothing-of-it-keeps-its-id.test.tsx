// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
//
// A new contact or client whose answer was lost, and whose retry gets a refusal
// that says nothing of it, is still the same save when pressed again: the first
// press may be stored, and a new id would make a second one. The person is told
// it may already be there. Each such refusal has its case (`records/undecided.ts`).
// Any other ends the save, a code on no list too. Every name is made up.

import { afterEach, expect, it } from 'vitest';
import {
  OperationsClient,
  type CallResult,
  type WireRefusal,
} from '../../apps/web/src/operations/client.ts';
import { AddClient } from '../../apps/web/src/screens/clients/add-client.tsx';
import { isUndecided, MAY_BE_THERE } from '../../apps/web/src/records/undecided.ts';
import { mount, settle } from '../surfaces/mount.tsx';
import { server, show, unmountAll } from './client-contacts-world.tsx';
import { json } from './mp-2-1-support.tsx';

afterEach(unmountAll);

const refusalStatus: Readonly<Record<string, number>> = {
  QUOTA_EXCEEDED: 429,
  SCOPE_NOT_GRANTED: 403,
};
type Code = WireRefusal['code'];
const refusal = (code: Code): WireRefusal => ({ refused: true, code, names: [], fixes: [] });
// A server newer than the page can say a code the page's own list lacks.
const UNLISTED = 'A_CODE_NOBODY_LISTED' as Code;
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
const DECIDED: readonly Code[] = [
  'SCOPE_NOT_GRANTED',
  'VERSION_STALE',
  'OPERATION_ID_REUSED',
  UNLISTED,
];
const REFUSALS = [
  ...UNDECIDED.map((code) => ({ code, same: true })),
  ...DECIDED.map((code) => ({ code, same: false })),
];
const statusOf = (code: string): number => refusalStatus[code] ?? 409;

it('the limit on media uploads is the server’s kept answer, so it ends the id', () => {
  const limit = (names: string[]) => ({ ...refusal('QUOTA_EXCEEDED'), names });
  expect(isUndecided(limit(['requests', 'person']))).toBe(true);
  expect(isUndecided(limit(['concurrent', 'person']))).toBe(true);
  expect(isUndecided(limit(['mediaUploads', 'person']))).toBe(false);
});

it.each(REFUSALS)(
  'a new contact, lost and then $code: pressed again it is the same save: $same',
  async ({ code, same }) => {
    const lost: CallResult<unknown> = { unavailable: true, because: 'No answer.' };
    const { sent, send } = server([lost, refusal(code)]);
    const view = await show(send);
    await view.click('[data-contact-add]');
    await view.type('#contact-new-name', 'Mo Diaz');
    for (let press = 0; press < 3; press += 1) {
      // eslint-disable-next-line no-await-in-loop -- one press after another
      await view.click('[data-contact-save]');
      // eslint-disable-next-line no-await-in-loop -- one act() scope at a time
      await settle();
      if (press === 1) expect(view.text().includes(MAY_BE_THERE)).toBe(same);
    }
    expect(sent).toHaveLength(3);
    expect(sent[1]?.operationId).toBe(sent[0]?.operationId);
    expect(sent[2]?.operationId === sent[0]?.operationId).toBe(same);
  },
);

it.each(REFUSALS)(
  'a new client, lost and then $code: pressed again it is the same save: $same',
  async ({ code, same }) => {
    const ids: unknown[] = [];
    const client = new OperationsClient({
      origin: '',
      businessKey: 'alpha',
      signedIn: true,
      fetch: (_url, init) => {
        ids.push((JSON.parse(String(init?.body)) as Record<string, unknown>)['operationId']);
        if (ids.length === 1) return Promise.reject(new TypeError('Failed to fetch'));
        return Promise.resolve(
          ids.length === 2
            ? json(refusal(code), statusOf(code))
            : json({ ok: true, recordId: null, revision: null, detail: {} }),
        );
      },
    });
    const page = await mount(<AddClient client={client} onAdded={() => null} />);
    await page.type('[data-client-add] input', 'Harbour Physio');
    for (let press = 0; press < 3; press += 1) {
      // eslint-disable-next-line no-await-in-loop -- one press after another
      await page.click('[data-client-add] button[type="submit"]');
      // eslint-disable-next-line no-await-in-loop -- one act() scope at a time
      await settle();
      if (press === 1) expect(page.text().includes(MAY_BE_THERE)).toBe(same);
    }
    expect(ids).toHaveLength(3);
    expect(ids[1]).toBe(ids[0]);
    expect(ids[2] === ids[0]).toBe(same);
  },
);
