// SPDX-License-Identifier: AGPL-3.0-only
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { createCli, type CliAnswer } from '../../apps/cli/client.ts';
import { rebuildApi, type World } from '../acceptance/world.ts';
import { hold, waiterOf } from '../support/lock-wait-race.ts';

async function twoWaiters(world: World, pid: number): Promise<void> {
  for (let attempt = 0; attempt < 500; attempt += 1) {
    // oxlint-disable-next-line no-await-in-loop -- observe both database backends waiting
    const [count] = await world.db.admin.execute<{ n: number }>(
      `with recursive behind(pid) as (
        select pid from pg_stat_activity where datname = current_database()
          and $1::int = any(pg_blocking_pids(pid))
        union select a.pid from pg_stat_activity a join behind b on b.pid = any(pg_blocking_pids(a.pid))
      ) select count(*)::int as n from behind`,
      [pid],
    );
    if ((count?.n ?? 0) >= 2) return;
    // oxlint-disable-next-line no-await-in-loop -- bounded schedule polling
    await delay(10);
  }
  throw new Error('both independent API backends must be waiting');
}

export async function racingImports(
  world: World,
  row: Readonly<Record<string, string>>,
): Promise<CliAnswer[]> {
  const first = rebuildApi(world);
  const second = rebuildApi(world);
  const held = await hold(world.db, async (execute) => {
    await execute('lock table public.clients in share mode');
  });
  const send = (instance: typeof first, credential: string) =>
    createCli({
      businessKey: 'alpha',
      credential,
      transport: async (path, body, token) =>
        await instance.api.request(path, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
          body,
        }),
    }).run('client.import', { operationId: randomUUID(), row, apply: true });
  try {
    const racing = [send(first, world.ada.token), send(second, world.mia.token)];
    await waiterOf(world.db, held);
    await twoWaiters(world, held.pid);
    await held.letGo();
    return await Promise.all(racing);
  } finally {
    await held.letGo();
    await Promise.all([first.close(), second.close()]);
  }
}
