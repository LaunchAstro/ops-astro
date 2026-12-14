// SPDX-License-Identifier: AGPL-3.0-only
import { expect } from 'vitest';
import { OperationsClient, type CallResult } from '../../apps/web/src/operations/client.ts';
import { referencesApi } from '../../apps/web/src/screens/brand-voice/references/api.ts';
import { withMediaStore, withReferenceScanner } from '../../packages/core-commands/src/index.ts';
import type { MediaScanner } from '../../packages/core-records/src/index.ts';
import { MEDIA_STORE } from '../acceptance/media-envelope.ts';
import { PASS_SCAN, send, startBody } from '../records/client-references-world.ts';
import { clientOf, openApp, seatedAt, signedInAs } from './client-login-lands-world.tsx';
import { browser, person, until } from './sign-in-page-world.tsx';

/** A real client session; only the identity provider, object store and scanner are doubles. */
export async function loginReach(key: 'alpha' | 'bravo', scanner: MediaScanner = PASS_SCAN) {
  MEDIA_STORE.clock.now = new Date();
  const who = person();
  const at = await seatedAt(key, await clientOf(key, 'Harbour Physio'), who);
  const using = browser([who]);
  const fetch: typeof globalThis.fetch = (input, init) =>
    withMediaStore(MEDIA_STORE, () =>
      withReferenceScanner(scanner, () => using.fetch(input, init)),
    );
  const page = await openApp({ ...using, fetch });
  await signedInAs(page, who);
  await until(() => page.view.find('[data-voice-mode="answer"]') !== null, 'client welcome');
  await until(() => page.view.find('[data-ai-permission]') !== null, 'client permission loaded');
  expect(page.sessions.session?.portal?.client?.id).toBe(at.clientId);
  const sessionId = page.sessions.session?.sessionId;
  if (sessionId === undefined) throw new Error('The client login did not establish a session.');
  const ended: string[] = [];
  const operations = new OperationsClient({
    origin: '',
    businessKey: key,
    signedIn: true,
    admitted: true,
    sessionId,
    fetch,
    onSessionEnded: (refusal) => ended.push(refusal.code),
  });
  return { at, using, page, operations, refs: referencesApi(operations, at.clientId), ended };
}

export function valueOf<T>(result: CallResult<T>): T {
  expect(result).toHaveProperty('ok', true);
  if (!('ok' in result)) throw new Error(JSON.stringify(result));
  return result.value;
}

export async function pendingReference(login: Awaited<ReturnType<typeof loginReach>>) {
  const { operationId, clientId: _clientId, ...file } = startBody(login.at.clientId);
  const handle = valueOf(await login.refs.start(file, operationId));
  const parts = valueOf(await login.refs.parts(handle.referenceId));
  send({ parts: parts.signed });
  return { referenceId: handle.referenceId, operationId, file };
}
