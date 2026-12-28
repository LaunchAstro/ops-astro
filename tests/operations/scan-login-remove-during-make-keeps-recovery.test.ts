// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: Separate make and remove CLI processes overlap before provider creation; removal must preserve recovery or wait so a retry ends all authority.
// Separate real CLI processes race with provider account creation paused.
// Real migrated Postgres and an HTTP stand-in; every credential is invented.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { expect, it } from 'vitest';
import { createFreshDatabase, databaseUrlFromEnvironment } from '../support/fresh-database.ts';

type Database = Awaited<ReturnType<typeof createFreshDatabase>>;
type Run = { readonly code: number | null; readonly stderr: string };

function latch() {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, promise };
}

function provider() {
  const arrived = latch();
  const release = latch();
  const created = latch();
  const users = new Map<string, string>();
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const body = chunks.length > 0 ? JSON.parse(Buffer.concat(chunks).toString()) : {};
    const answer = (code: number, value: unknown) => {
      res.writeHead(code, { 'content-type': 'application/json' });
      res.end(JSON.stringify(value));
    };
    if (req.url === '/admin/users' && req.method === 'POST') {
      arrived.open();
      await release.promise;
      users.set(body.id, body.email);
      created.open();
      answer(200, { id: body.id });
    } else if (req.url === '/token?grant_type=password') {
      answer(200, { access_token: 'invented-access-token' });
    } else {
      const id = req.url?.slice('/admin/users/'.length) ?? '';
      if (!users.has(id)) answer(404, {});
      else if (req.method === 'DELETE') {
        users.delete(id);
        answer(200, {});
      } else answer(200, { id, email: users.get(id) });
    }
  });
  return { arrived, release, created, users, server };
}

function cli(db: Database, dir: string, port: number, step: string) {
  const lookup = new URL(databaseUrlFromEnvironment() ?? '');
  lookup.pathname = `/${db.name}`;
  const child = spawn(process.execPath, ['scripts/security/scan-login.mjs', step], {
    env: {
      ...process.env,
      SCAN_LOGIN_PLACE: 'local',
      SCAN_LOGIN_FILE: join(dir, 'login.json'),
      SCAN_TOKEN_FILE: join(dir, 'token'),
      DATABASE_URL: db.appUrl,
      DATABASE_LOOKUP_URL: lookup.href,
      GOTRUE_URL: `http://127.0.0.1:${String(port)}`,
      SUPABASE_SERVICE_KEY: 'invented-service-key',
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  const result = new Promise<Run>((resolve) => {
    let stderr = '';
    child.stderr.on('data', (data: Buffer) => {
      stderr += data.toString();
    });
    child.on('close', (code) => resolve({ code, stderr }));
  });
  return { result, kill: () => child.kill('SIGKILL') };
}

type World = {
  db: Database;
  dir: string;
  stand: ReturnType<typeof provider>;
  cli: (step: string) => ReturnType<typeof cli>;
};

async function fixture(work: (world: World) => Promise<void>): Promise<void> {
  const db = await createFreshDatabase({ part: 'scanmakerm' });
  const dir = mkdtempSync(join(tmpdir(), 'scan-make-remove-'));
  const stand = provider();
  const running: Promise<Run>[] = [];
  try {
    const alpha = randomUUID();
    await db.admin.execute(
      'insert into public.businesses (business_id, id, key, name) values ($1, $1, $2, $3)',
      [alpha, 'alpha', 'Alpha'],
    );
    await new Promise<void>((resolve) => {
      stand.server.listen(0, '127.0.0.1', resolve);
    });
    const { port } = stand.server.address() as AddressInfo;
    await work({
      db,
      dir,
      stand,
      cli: (step) => {
        const run = cli(db, dir, port, step);
        running.push(run.result);
        return run;
      },
    });
  } finally {
    stand.release.open();
    await Promise.all(running);
    await new Promise<void>((resolve) => {
      stand.server.close(() => resolve());
    });
    await db.drop();
    rmSync(dir, { recursive: true, force: true });
  }
}

async function madePending(w: World) {
  const make = w.cli('make');
  await Promise.race([
    w.stand.arrived.promise,
    make.result.then((out) => {
      throw new Error(`make exited before creation: ${out.stderr}`);
    }),
  ]);
  expect(existsSync(join(w.dir, 'login.json'))).toBe(true);
  expect(w.stand.users.size).toBe(0);
  return make;
}

/** Observe remove exiting or waiting for the maker, before provider creation resumes. */
async function boundary(db: Database, removal: Promise<Run>): Promise<void> {
  let finished = false;
  void removal.then(() => {
    finished = true;
    return true;
  });
  const until = Date.now() + 5_000;
  for (;;) {
    if (finished) return;
    // eslint-disable-next-line no-await-in-loop -- observe the remover's own backend
    const waiting = await db.admin.execute<{ n: number }>(
      `select count(*)::int as n from pg_stat_activity
        where datname = current_database() and state = 'active' and wait_event_type = 'Lock'`,
    );
    if ((waiting[0]?.n ?? 0) > 0) return;
    if (Date.now() > until) throw new Error('remove neither finished nor waited');
    // eslint-disable-next-line no-await-in-loop -- bounded polling for the process boundary
    await sleep(25);
  }
}

async function removedOnRetry(w: World): Promise<void> {
  const again = await w.cli('remove').result;
  expect(again.code, again.stderr).toBe(0);
  const [live] = await w.db.admin.execute<{ n: number }>(
    'select count(*)::int as n from public.person_logins where active',
  );
  expect({
    providerUsers: w.stand.users.size,
    liveMappings: live?.n,
    record: existsSync(join(w.dir, 'login.json')),
    token: existsSync(join(w.dir, 'token')),
  }).toEqual({ providerUsers: 0, liveMappings: 0, record: false, token: false });
}

const live = it.skipIf(databaseUrlFromEnvironment() === undefined);

live(
  'remove overlapping an unfinished make preserves recovery for a retry to end all authority',
  async () => {
    await fixture(async (w) => {
      const make = await madePending(w);
      const removal = w.cli('remove').result;
      await boundary(w.db, removal);
      w.stand.release.open();
      const made = await make.result;
      expect(made.code, made.stderr).toBe(0);
      await removal;
      await removedOnRetry(w);
    });
  },
);

live(
  'remove retains a killed maker recovery record on 404 until the in-flight creation lands',
  async () => {
    await fixture(async (w) => {
      const make = await madePending(w);
      expect(make.kill()).toBe(true);
      expect((await make.result).code).toBeNull();
      const removed = await w.cli('remove').result;
      const kept = existsSync(join(w.dir, 'login.json'));
      w.stand.release.open();
      await w.stand.created.promise;
      // Check both the transient 404 and the eventual recovery, so a process
      // lock alone cannot turn this proof green while losing the durable id.
      expect.soft({ code: removed.code, kept }).toEqual({ code: 1, kept: true });
      await removedOnRetry(w);
    });
  },
);
