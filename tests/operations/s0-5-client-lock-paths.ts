// SPDX-License-Identifier: AGPL-3.0-only
//
// What `s0-5-client-lock.test.ts` asks of the two other ways in: the app's own
// client (`OperationsClient`, a signed-in browser's calls) and an agent's
// credential. Each is sent the client change on the task every content
// command's fixture touched, after the CLI and API leg has restored the binned
// ones. A helper, not a suite.

import { OperationsClient, isRefusal } from '../../apps/web/src/operations/client.ts';
import type { InternalTaskDetail } from '../../packages/core-wire/src/index.ts';
import type { Harness } from '../acceptance/role-case-harness.ts';
import { PROPOSAL } from '../acceptance/role-case-bodies.ts';
import { asBrowser } from '../support/sign-in.ts';
import { changed, fingerprint } from './s0-5-effect-diff.ts';
import { newClient, revisionOf, setPartyBody, touched } from './s0-5-client-lock-world.ts';

/** Ada signed in to the app, every call through the served API. */
const appOf = ({ world }: Harness): OperationsClient =>
  new OperationsClient({
    origin: 'http://api.test',
    businessKey: 'alpha',
    signedIn: true,
    fetch: asBrowser(
      world.ada.token,
      async (url, init) => await world.api.fetch(new Request(url, init)),
    ),
  });

/** One task through the app: its read says it has content, and the change is refused. */
async function appFaults(
  app: OperationsClient,
  name: string,
  taskId: string,
  client: string,
): Promise<string[]> {
  const read = await app.read<{ readonly task: InternalTaskDetail }>('task.read', {
    recordId: taskId,
  });
  const found: string[] = [];
  if (!('ok' in read)) found.push(`${name}: the app could not read its task`);
  // The app disables the client field on this answer (`ClientField.tsx`).
  else if (read.value.task.hasContent !== true) found.push(`${name}: the app is told it is empty`);
  const answer = await app.mutate(
    'task.set_party',
    { recordId: taskId, fields: { client } },
    { expectedRevision: await revisionOf(taskId) },
  );
  const code = isRefusal(answer) ? answer.code : 'not refused';
  if (code !== 'CLIENT_LOCKED') found.push(`${name}: the app was answered ${code}`);
  return found;
}

/** Every touched task through the app; what was wrong, any row written included. */
export async function lockedThroughTheApp(harness: Harness): Promise<string[]> {
  const [app, client] = [appOf(harness), await newClient()];
  const before = await fingerprint(harness.world.db.admin);
  const found: string[] = [];
  for (const [name, taskId] of touched) {
    // eslint-disable-next-line no-await-in-loop -- one task at a time, one digest over them all
    found.push(...(await appFaults(app, name, taskId, client)));
  }
  const wrote = changed(before, await fingerprint(harness.world.db.admin));
  return [...found, ...wrote.map((table) => `the app: wrote ${table}`)];
}

/** An empty task's client changes through the app: the refusals above are the content's. */
export async function emptyMovesThroughTheApp(harness: Harness): Promise<string> {
  const task = await harness.freshTask('s0-5 an empty task in the app');
  const answer = await appOf(harness).mutate(
    'task.set_party',
    { recordId: task.id, fields: { client: await newClient() } },
    { expectedRevision: task.revision },
  );
  return isRefusal(answer) ? answer.code : 'ok' in answer ? 'ok' : 'unavailable';
}

/** The agent's live credential, and the task it was picked up on. */
async function pickedUp(harness: Harness): Promise<{ credential: string; taskId: string }> {
  const task = await harness.freshTask('s0-5 a task an agent works');
  const decided = await harness.reserve(task, `${PROPOSAL.purpose}_client_lock`);
  const { reservationId } = decided.body['detail'] as Record<string, unknown>;
  const picked = await harness.asAgent('task.pickup', { reservationId });
  if (picked.code !== 'ok') throw new Error(`s0-5 client lock: pickup answered ${picked.code}`);
  const detail = picked.body['detail'] as Record<string, unknown>;
  return { credential: String(detail['credential']), taskId: task.id };
}

/**
 * Every touched task, and the agent's own, under its live credential: the
 * client change is no agent's, so it is refused as an operation outside every
 * delegation and writes nothing. The same credential reads its own task, so
 * the refusals are not a dead credential's.
 */
export async function lockedToAnAgent(harness: Harness): Promise<string[]> {
  const { credential, taskId: own } = await pickedUp(harness);
  const client = await newClient();
  const before = await fingerprint(harness.world.db.admin);
  const found: string[] = [];
  for (const [name, taskId] of [...touched, ["the agent's own task", own] as const]) {
    // eslint-disable-next-line no-await-in-loop -- one task at a time, one digest over them all
    const body = await setPartyBody(taskId, client);
    // eslint-disable-next-line no-await-in-loop
    const answer = await harness.asAgent('task.set_party', body, credential);
    if (answer.status !== 403 || answer.code !== 'DELEGATION_EXCLUDES_OPERATION') {
      found.push(`${name}: the agent was answered ${String(answer.status)} ${answer.code}`);
    }
  }
  const wrote = changed(before, await fingerprint(harness.world.db.admin));
  found.push(...wrote.map((table) => `the agent: wrote ${table}`));
  const control = await harness.asAgent('task.read', { recordId: own }, credential);
  if (control.code !== 'ok') found.push(`the agent's own task read answered ${control.code}`);
  return found;
}
