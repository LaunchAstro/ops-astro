// SPDX-License-Identifier: AGPL-3.0-only
/* eslint-disable max-lines-per-function -- races share one real application world */
import { describe, expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import {
  give,
  harness,
  outcome,
  tia,
  tiaToken,
  useClientsWorld,
} from '../authority/c32-clients-world.ts';
import { hold, waiterOf } from '../support/lock-wait-race.ts';
import { freshClient } from './client-record-world.ts';
import { send } from './client-contacts-commands-world.ts';
import { TAG, addTag, stored, tagRecordCount, tagsOf, unique } from './client-tags-world.ts';

useClientsWorld();
const OK = { status: 200, code: 'ok' };

const holdChain = async () =>
  await hold(harness.world.db, async (execute) => {
    await execute('select pg_advisory_xact_lock(hashtextextended($1, 0))', [
      harness.world.alpha.toLowerCase(),
    ]);
  });

describe.skipIf(serverUrl === undefined)('client tag vocabulary under concurrent writes', () => {
  it('a business-wide grant lost during the final audit wait rolls back a newly created name even when the client grant remains', async () => {
    const client = await freshClient('Late Tag Authority');
    await addTag(client.id, unique('Installed Vocabulary'));
    expect(
      outcome(
        await give({
          holderId: tia.personId,
          collection: 'record',
          action: 'write',
          clientId: client.id,
        }),
      ),
    ).toEqual(OK);
    const granted = await give({ holderId: tia.personId, collection: 'record', action: 'write' });
    expect(outcome(granted)).toEqual(OK);
    const grantId = (granted.body['detail'] as { grantId: string }).grantId;
    const before = await stored();
    const name = unique('Must Not Survive');
    const chain = await holdChain();
    const writing = send(TAG.add(client.id, name), { token: tiaToken });
    try {
      await waiterOf(harness.world.db, chain);
      await harness.world.db.admin.execute(
        'update public.grants set expires_at = clock_timestamp() where id = $1',
        [grantId],
      );
    } finally {
      await chain.letGo();
    }
    expect(outcome(await writing)).toEqual({ status: 403, code: 'SCOPE_NOT_GRANTED' });
    expect(await tagRecordCount(name)).toBe(0);
    expect(await stored()).toEqual(before);
  });

  it('a rename and creation of the same case-insensitive name leave one tag record', async () => {
    const a = await freshClient('Rename Race');
    const b = await freshClient('Create Race');
    const tag = await addTag(a.id, unique('Before Race'));
    const name = unique('Racing Name');
    const both = await Promise.all([
      send(['/client_tag/rename', { tagRecordId: tag, name, expectedRevision: 1 }]),
      send(TAG.add(b.id, name.toUpperCase())),
    ]);
    expect(outcome(both[1]!)).toEqual(OK);
    expect([200, 422]).toContain(both[0]?.status);
    expect(await tagRecordCount(name)).toBe(1);
  });

  it('a link waiting behind a committed delete is refused and leaves no dangling tag link', async () => {
    const a = await freshClient('Delete Race');
    const b = await freshClient('Link Race');
    const tag = await addTag(a.id, unique('Delete Before Link'));
    const chain = await holdChain();
    const deleting = send(['/client_tag/delete', { tagRecordId: tag, expectedRevision: 1 }]);
    let linking: ReturnType<typeof send> | undefined;
    try {
      await waiterOf(harness.world.db, chain);
      const [deletingBackend] = await harness.world.db.admin.execute<{ readonly pid: number }>(
        `select pid from pg_stat_activity where datname = current_database()
          and $1::int = any(pg_blocking_pids(pid))`,
        [chain.pid],
      );
      if (deletingBackend === undefined) throw new Error('delete backend was not waiting');
      linking = send(TAG.link(b.id, tag));
      await waiterOf(harness.world.db, { pid: deletingBackend.pid, letGo: chain.letGo });
    } finally {
      await chain.letGo();
    }
    expect(outcome(await deleting)).toEqual(OK);
    if (linking === undefined) throw new Error('link was not started');
    expect(outcome(await linking)).toEqual({ status: 404, code: 'CLIENT_TAG_NOT_FOUND' });
    expect(await tagsOf(a.id)).toEqual([]);
    expect(await tagsOf(b.id)).toEqual([]);
  });
});
