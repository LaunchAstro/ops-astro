// SPDX-License-Identifier: AGPL-3.0-only
//
// PICKUP-REPLAY proof group 2: the API process and Postgres both restart
// between the pickup's commit and its retry, with the same persisted key.
//
// Opt-in, because it restarts a database server. It runs only when
// `PICKUP_REPLAY_API_PORT` names a spare loopback port, the one after it spare too, and
// `PICKUP_REPLAY_PG_CONTAINER` names the lane's own container, which must be
// the one `DATABASE_ADMIN_URL` points at. It stops only the PIDs it started.

import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADVISORY, holdOperationDoor, meetAtLock } from '../support/at-once.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { pathOf } from '../../packages/core-wire/src/surface.ts';
import { LOCAL_KEY_FILE } from '../../packages/core-records/src/authority/credential-keys.ts';
import { BUSINESS_KEY, ISSUER } from '../api/fixture.ts';
import { sharedKeySetUrl } from '../support/sign-in.ts';
import { detailOf, replayWorld, type Approver, type ReplayWorld } from './pickup-replay-harness.ts';

const serverUrl = databaseUrlFromEnvironment();
const port = process.env['PICKUP_REPLAY_API_PORT'];
/** A second API process: one server holds one connection, so its own requests never meet. */
const secondPort = String(Number(port) + 1);
const container = process.env['PICKUP_REPLAY_PG_CONTAINER'];
const DENIED = new Set(['8790', '8793', '8797', '8798', '8799', '5190', '5197', '5198', '5199']);
const enabled =
  serverUrl !== undefined &&
  port !== undefined &&
  /^[0-9]{4,5}$/u.test(port) &&
  !DENIED.has(port) &&
  !DENIED.has(secondPort) &&
  container === 'ops-astro-pickup-replay-pg';

const sleep = async (ms: number): Promise<void> => {
  await new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
};

const health = async (at: string): Promise<boolean> => {
  try {
    return (await fetch(`http://127.0.0.1:${at}/api/health`)).status === 200;
  } catch {
    return false;
  }
};

interface Running {
  readonly pid: number;
  stop(): Promise<void>;
}

describe.skipIf(!enabled)('a lost pickup across an API and Postgres restart', () => {
  let world: ReplayWorld;
  let approver: Approver;
  const started: number[] = [];

  /** The API process's environment: this fixture's database, keys and business. */
  const apiEnvironment = async (at: string): Promise<NodeJS.ProcessEnv> => {
    const admin = new URL(serverUrl as string);
    admin.pathname = `/${world.fixture.db.name}`;
    return {
      PATH: process.env['PATH'] ?? '',
      API_PORT: at,
      DATABASE_URL: world.fixture.db.appUrl,
      DATABASE_ADMIN_URL: admin.toString(),
      SUPABASE_KEY_SET_URL: await sharedKeySetUrl(),
      GOTRUE_URL: ISSUER,
      GATE_SIGNING_KEY_ID: world.fixture.environment.GATE_SIGNING_KEY_ID,
      GATE_SIGNING_SECRET: world.fixture.environment.GATE_SIGNING_SECRET,
      // The fixture's one business, named here as `restart-process.ts` names
      // its world's, so startup recovery neither refuses an unset scope nor
      // takes a checkout's `.local/recovery.env` keys for this database's.
      RECOVERY_BUSINESS_KEYS: BUSINESS_KEY,
    };
  };

  async function startApi(at: string = port as string): Promise<Running> {
    if (await health(at)) throw new Error(`something already answers on ${at}`);
    const child: ChildProcess = spawn(process.execPath, ['apps/api/server.ts'], {
      env: await apiEnvironment(at),
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let complaint = '';
    child.stderr?.on('data', (chunk: Buffer) => {
      complaint += chunk.toString('utf8');
    });
    const pid = child.pid as number;
    started.push(pid);
    let exited = false;
    child.once('exit', () => {
      exited = true;
    });
    for (let attempt = 0; attempt < 150; attempt += 1) {
      // eslint-disable-next-line no-await-in-loop
      if (exited || (await health(at))) break;
      // eslint-disable-next-line no-await-in-loop
      await sleep(100);
    }
    if (exited || !(await health(at))) {
      throw new Error(`the API process did not answer: ${complaint.trim() || '(no stderr)'}`);
    }
    return {
      pid,
      stop: async () => {
        const gone = new Promise<void>((resolve) => {
          if (exited) resolve();
          else child.once('exit', () => resolve());
        });
        process.kill(pid, 'SIGTERM');
        await gone;
      },
    };
  }

  const overHttp = async (
    name: Parameters<typeof pathOf>[0],
    body: Readonly<Record<string, unknown>>,
    credential?: string,
    at: string = port as string,
  ): Promise<{ status: number; body: Record<string, unknown> }> => {
    const { tokenFor } = await import('../api/fixture.ts');
    const response = await fetch(`http://127.0.0.1:${at}/api/a/b/${BUSINESS_KEY}${pathOf(name)}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${await tokenFor(world.fixture.agent.subject)}`,
        ...(credential === undefined ? {} : { 'x-agent-delegation': credential }),
      },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };

  /** Five retries over two processes: one from each is seen waiting at the operation's one door. */
  const fiveRetries = async (body: { readonly operationId: string }) => {
    const { fixture } = world;
    const door = await holdOperationDoor(
      fixture.db.appUrl,
      fixture.business,
      fixture.agentActorId,
      body.operationId,
    );
    return await meetAtLock(
      fixture.db.admin,
      [door],
      ADVISORY,
      Array.from({ length: 5 }, (_, n) => async () => {
        const at = n % 2 === 0 ? undefined : secondPort;
        return await overHttp('task.pickup', body, undefined, at);
      }),
      2,
    );
  };

  async function restartPostgres(): Promise<void> {
    const docker = spawnSync('/usr/local/bin/docker', ['restart', container as string], {
      encoding: 'utf8',
    });
    expect(docker.status, docker.stderr).toBe(0);
    for (let attempt = 0; attempt < 120; attempt += 1) {
      try {
        // eslint-disable-next-line no-await-in-loop
        if ((await world.scalar('select 1::text as v', [])) === '1') return;
      } catch {
        // Not accepting connections yet.
      }
      // eslint-disable-next-line no-await-in-loop
      await sleep(250);
    }
    throw new Error('Postgres did not come back');
  }

  beforeAll(async () => {
    world = await replayWorld('prr');
    approver = await world.approver('restart-approver');
  }, 120_000);

  afterAll(async () => {
    for (const pid of started) {
      try {
        process.kill(pid, 0);
        process.kill(pid, 'SIGTERM');
      } catch {
        // Already gone.
      }
    }
    await world?.fixture.drop();
  });

  it('replays the same usable credential after both restart, and concurrently', async () => {
    const keyFile = readFileSync(LOCAL_KEY_FILE, 'utf8');
    const { taskId, reservationId } = await world.approved(approver, 'restart_lost');
    const first = await startApi();
    const body = { operationId: randomUUID(), reservationId };
    const lost = await overHttp('task.pickup', body);
    expect(lost.status, JSON.stringify(lost.body)).toBe(200);
    const credential = String(detailOf(lost as never)['credential']);
    const before = await world.counts(taskId);
    await first.stop();

    await restartPostgres();
    const second = await startApi();
    const beside = await startApi(secondPort);
    expect(readFileSync(LOCAL_KEY_FILE, 'utf8')).toBe(keyFile);

    const answers = await fiveRetries(body);
    for (const answer of answers) {
      expect(answer.status, JSON.stringify(answer.body)).toBe(200);
      expect(detailOf(answer as never)['credential']).toBe(credential);
      expect(detailOf(answer as never)['leaseId']).toBe(detailOf(lost as never)['leaseId']);
    }
    expect(await world.counts(taskId)).toStrictEqual(before);

    const comment = await overHttp(
      'task.comment',
      {
        operationId: randomUUID(),
        recordId: taskId,
        body: 'after both restarts',
        audience: 'internal',
      },
      credential,
    );
    expect(comment.status, JSON.stringify(comment.body)).toBe(200);
    await second.stop();
    await beside.stop();
  }, 180_000);
});
