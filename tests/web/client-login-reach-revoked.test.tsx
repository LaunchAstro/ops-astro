// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
// @database-suite conformance isolation: Client login revocation during reference upload and both completion/revoke lock orders through the real API (#2742)
import { randomUUID } from 'node:crypto';
import { afterEach, expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import { MEDIA_STORE } from '../acceptance/media-envelope.ts';
import { useSignInWorld, world } from '../api/sign-in-world.ts';
import { codeOf, holdClient, sendOwn } from '../records/brand-voice-submit-racers.ts';
import { PASS_SCAN } from '../records/client-references-world.ts';
import { gate, waitingOn } from '../support/lock-waits.ts';
import { revoked, type Opened, type Seated } from './client-login-lands-world.tsx';
import type { Member } from '../commands/fixture.ts';
import { loginReach, pendingReference, valueOf } from './client-login-reach-world.tsx';
import { until } from './sign-in-page-world.tsx';

useSignInWorld('clientreachrevoked');
let page: Opened | undefined;
afterEach(async () => {
  await page?.view.unmount();
  page = undefined;
  sessionStorage.clear();
});
const test = it.skipIf(serverUrl === undefined);
const ended = { refused: true, code: 'AUTH_ACCESS_ENDED' };

async function revokeOwn(at: Seated): Promise<string> {
  const owner = (at.key === 'alpha' ? world.ada : world.bea) as unknown as Member;
  return codeOf(
    await sendOwn(world.db.appUrl, at.business, owner, {
      command: 'client_login.revoke',
      operationId: randomUUID(),
      clientId: at.clientId,
    }),
  );
}

test('ending the login during upload refuses completion, replay and URL renewal, and ends the page session', async () => {
  const login = await loginReach('alpha');
  page = login.page;
  const ready = await pendingReference(login);
  valueOf(await login.refs.complete(ready.referenceId, randomUUID()));
  const signed = valueOf(await login.refs.signRead(ready.referenceId));
  const upload = await pendingReference(login);
  expect(await revoked(login.at)).toBe('applied');
  const calls = MEDIA_STORE.calls.length;
  expect(await login.refs.complete(upload.referenceId, randomUUID())).toMatchObject(ended);
  expect(await login.refs.start(upload.file, upload.operationId)).toMatchObject(ended);
  expect(await login.refs.parts(upload.referenceId)).toMatchObject(ended);
  expect(await login.refs.signRead(ready.referenceId)).toMatchObject(ended);
  expect(MEDIA_STORE.calls).toHaveLength(calls);
  expect(login.ended).toContain('AUTH_ACCESS_ENDED');
  const clock = MEDIA_STORE.clock.now;
  try {
    MEDIA_STORE.clock.now = new Date(Date.parse(signed.expiresAt) + 1);
    expect(MEDIA_STORE.send('GET', signed.url, new Uint8Array())).toMatchObject({
      status: 403,
      why: 'expired',
    });
  } finally {
    MEDIA_STORE.clock.now = clock;
  }
  const current = page;
  await current.go(`/portal/${login.at.clientId}/brand-voice/references/`);
  await until(() => current.sessions.session === null, 'page session ended');
  expect(current.view.find('[data-reason="session-ended"]')).not.toBeNull();
});

test('revoke owns the access lock first: completion cannot seal or replay after it commits', async () => {
  const login = await loginReach('alpha');
  page = login.page;
  const upload = await pendingReference(login);
  const hold = await holdClient(world.db.appUrl, login.at.business, login.at.clientId);
  const ending = revokeOwn(login.at);
  let completion: ReturnType<typeof login.refs.complete> | undefined;
  const operationId = randomUUID();
  const calls = MEDIA_STORE.calls.length;
  try {
    await waitingOn(world.db.admin, 'transactionid', 'public.clients');
    completion = login.refs.complete(upload.referenceId, operationId);
    await waitingOn(world.db.admin, 'advisory', 'pg_advisory_xact_lock');
  } finally {
    await hold.letGo();
    await Promise.allSettled([ending, completion]);
  }
  expect(await ending).toBe('applied');
  // The request resolved its login before waiting; its post-lock authority check sees no grant.
  expect(await completion).toMatchObject({ refused: true, code: 'SCOPE_NOT_GRANTED' });
  expect(await login.refs.complete(upload.referenceId, operationId)).toMatchObject(ended);
  expect(MEDIA_STORE.calls).toHaveLength(calls);
});

test('completion owns the access lock first: it finishes before revoke, then cannot replay or renew', async () => {
  const scanning = gate();
  const resume = gate();
  const login = await loginReach('bravo', {
    engine: PASS_SCAN.engine,
    scan: async (chunks) => {
      scanning.release();
      await resume.promise;
      return await PASS_SCAN.scan(chunks);
    },
  });
  page = login.page;
  const upload = await pendingReference(login);
  const operationId = randomUUID();
  const completion = login.refs.complete(upload.referenceId, operationId);
  let ending: Promise<string> | undefined;
  try {
    await Promise.race([
      scanning.promise,
      completion.then((result) => {
        throw new Error(`Completion answered before scanning: ${JSON.stringify(result)}`);
      }),
    ]);
    ending = revokeOwn(login.at);
    await waitingOn(world.db.admin, 'advisory', 'pg_advisory_xact_lock');
  } finally {
    resume.release();
    await Promise.allSettled([completion, ending]);
  }
  valueOf(await completion);
  expect(await ending).toBe('applied');
  const calls = MEDIA_STORE.calls.length;
  expect(await login.refs.complete(upload.referenceId, operationId)).toMatchObject(ended);
  expect(await login.refs.parts(upload.referenceId)).toMatchObject(ended);
  expect(await login.refs.signRead(upload.referenceId)).toMatchObject(ended);
  expect(MEDIA_STORE.calls).toHaveLength(calls);
});
