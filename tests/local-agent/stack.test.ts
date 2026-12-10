// SPDX-License-Identifier: AGPL-3.0-only
//
// LA-1 cut 3: the one-command local stack. It refuses off the laptop and
// while the runner's Codex home is not signed in to the ChatGPT plan, before
// anything is written; it files the runner key for custody only, 0600, never
// through a symlink, and writes the API's settings for a `local-gpt` broker
// that the composition root accepts as they stand.

import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { brokerSettings } from '../../apps/api/model-broker.ts';
import { startStack, type Stack } from '../../apps/local-agent/stack.ts';
import { makeWorld, RUNNER_KEY, sourced, type World } from './world.ts';

const printed: string[] = [];
const stacks: Stack[] = [];
let world: World | undefined;
afterEach(async () => {
  printed.length = 0;
  await Promise.all(stacks.splice(0).map(async (stack) => await stack.close()));
  world?.remove();
  world = undefined;
});

const fresh = (options?: { absentHome?: boolean }): World => {
  world = makeWorld(options);
  return world;
};

async function start(w: World, overrides: Record<string, string | undefined> = {}) {
  const started = await startStack({ ...w.env, ...overrides }, w.userHome, (line) =>
    printed.push(line),
  );
  if (started.ok) stacks.push(started.stack);
  return started;
}

/** Every path under the runner's home, or null while there is no home. */
function tree(home: string): string[] | null {
  if (!existsSync(home)) return null;
  return readdirSync(home, { recursive: true, encoding: 'utf8' }).toSorted();
}

/** A Codex for a home that is not signed in, kept outside the runner's home. */
function notSignedIn(w: World): string {
  const bin = join(dirname(w.agentHome), 'codex-not-signed-in');
  writeFileSync(bin, "#!/bin/sh\necho 'Not logged in'\nexit 1\n", { mode: 0o755 });
  return bin;
}

describe('what the stack refuses before writing anything', () => {
  it('refuses a first start with no Codex login, and the home it names stays absent', async () => {
    const w = fresh({ absentHome: true });
    expect(existsSync(w.agentHome)).toBe(false);
    const overrides = { OPS_LOCAL_AGENT_CODEX_BIN: notSignedIn(w) };
    expect(await start(w, overrides)).toMatchObject({ ok: false, code: 'CODEX_NOT_SIGNED_IN' });
    expect(existsSync(w.agentHome)).toBe(false);
  });

  it('refuses a Codex file that cannot execute without writing or echoing its path', async () => {
    const w = fresh();
    const bin = join(w.userHome, 'not-executable');
    writeFileSync(bin, '#!/bin/sh\nexit 0\n', { mode: 0o600 });
    const before = tree(w.agentHome);
    expect(await start(w, { OPS_LOCAL_AGENT_CODEX_BIN: bin })).toMatchObject({
      ok: false,
      code: 'CODEX_NOT_FOUND',
    });
    expect(tree(w.agentHome)).toEqual(before);
    expect(printed.join('\n')).not.toContain(bin);
  });

  it.each([
    ['with no Codex to run', { OPS_LOCAL_AGENT_CODEX_BIN: '/no/codex' }, {}, 'CODEX_NOT_FOUND'],
    [
      'a key custody cannot file',
      { OPS_LOCAL_AGENT_KEY: `a key with spaces ${RUNNER_KEY}` },
      {},
      'KEY_REFUSED',
    ],
    [
      'a session-token-like runner key',
      { OPS_LOCAL_AGENT_KEY: `sess-${RUNNER_KEY}` },
      {},
      'KEY_REFUSED',
    ],
    ['off the laptop', { OPS_ENVIRONMENT: 'staging' }, {}, 'LOCAL_ONLY'],
    ['with a Codex home that is not signed in', {}, { login: 'none' }, 'CODEX_NOT_SIGNED_IN'],
    ['on an API-key login, which bills', {}, { login: 'apikey' }, 'CODEX_NOT_SIGNED_IN'],
    [
      'an installation with a quote',
      { OPS_LOCAL_AGENT_INSTALLATION: "it's" },
      {},
      'SETTING_MALFORMED',
    ],
  ])('refuses %s', async (_label, overrides, knobs, code) => {
    const w = fresh();
    w.knobs(knobs);
    const before = tree(w.agentHome);
    expect(await start(w, overrides)).toMatchObject({ ok: false, code });
    expect(tree(w.agentHome)).toEqual(before);
    if ('OPS_LOCAL_AGENT_KEY' in overrides) {
      expect(printed.join('\n')).not.toContain(overrides.OPS_LOCAL_AGENT_KEY);
    }
  });
});

describe('invalid home permissions and ports', () => {
  it.each([
    ['a home others can write to', 0o777, {}, 'HOME_NOT_PRIVATE'],
    ['a home its group can write to', 0o770, {}, 'HOME_NOT_PRIVATE'],
    ['a home only others can write to', 0o702, {}, 'HOME_NOT_PRIVATE'],
    ['a port that is not a port', 0o700, { OPS_LOCAL_AGENT_PORT: '70000' }, 'SETTING_MALFORMED'],
  ])('refuses %s', async (_label, mode, overrides, code) => {
    const w = fresh();
    chmodSync(w.agentHome, mode);
    const before = tree(w.agentHome);
    expect(await start(w, overrides)).toMatchObject({ ok: false, code });
    expect(tree(w.agentHome)).toEqual(before);
  });
});

it.skipIf(process.getuid?.() === 0)(
  'refuses a home someone else owns before checking login',
  async () => {
    const w = fresh();
    expect(await start(w, { OPS_LOCAL_AGENT_HOME: '/' })).toMatchObject({
      ok: false,
      code: 'HOME_NOT_OWNED',
    });
  },
);

it('names an unfinished takeover file when the home cannot be claimed', async () => {
  const w = fresh();
  const { pid } = spawnSync(process.execPath, ['-e', '']);
  writeFileSync(join(w.agentHome, 'runner.lock'), String(pid));
  const takeover = join(w.agentHome, 'runner.lock.takeover');
  writeFileSync(takeover, '1 left');
  const started = await start(w);
  expect(started).toMatchObject({ ok: false, code: 'LOCAL_HOME_IN_USE' });
  expect(started.ok ? '' : started.message).toContain(`remove ${takeover}`);
});

describe('what the stack refuses once signed in, before it files the key', () => {
  it('refuses a home gone by the time the login answers, and makes none to file the key in', async () => {
    const w = fresh();
    w.knobs({ login: 'vanish' });
    expect(await start(w)).toMatchObject({ ok: false, code: 'HOME_NOT_OWNED' });
    expect(tree(w.agentHome)).toBeNull();
  });

  it('refuses a home opened to others while the login was checked, and files no key there', async () => {
    const w = fresh();
    w.knobs({ login: 'loosen' });
    const before = tree(w.agentHome);
    expect(await start(w)).toMatchObject({ ok: false, code: 'HOME_NOT_PRIVATE' });
    expect(tree(w.agentHome)).toEqual(before);
  });
});

/** A loopback port nothing listens on now. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address() as { port: number };
  await new Promise((resolve) => {
    server.close(resolve);
  });
  return port;
}

// eslint-disable-next-line max-lines-per-function -- one started stack per case
describe('a started stack', () => {
  it('files the runner key for custody alone, 0600, and prints it nowhere', async () => {
    const w = fresh();
    const started = await start(w);
    if (!started.ok) throw new Error(started.code);
    const { credentialsFile, apiEnvFile } = started.stack;
    expect(JSON.parse(readFileSync(credentialsFile, 'utf8'))).toEqual([
      {
        ref: 'local_runner',
        kind: 'api_key',
        account: 'chatgpt-plan',
        destination: 'local_gpt',
        header: 'authorization',
        value: RUNNER_KEY,
      },
    ]);
    expect(statSync(credentialsFile).mode & 0o777).toBe(0o600);
    expect(statSync(apiEnvFile).mode & 0o777).toBe(0o600);
    expect(readFileSync(apiEnvFile, 'utf8')).not.toContain(RUNNER_KEY);
    expect(printed.join('\n')).not.toContain(RUNNER_KEY);
  });

  it('writes the settings the API accepts as a local-gpt broker against this runner', async () => {
    const w = fresh();
    const started = await start(w);
    if (!started.ok) throw new Error(started.code);
    const settings = brokerSettings(sourced(started.stack.apiEnvFile));
    expect(settings).toMatchObject({
      kind: 'configured',
      provider: 'local-gpt',
      routes: [{ provider: 'local_gpt', reach: 'cloud', credentialKind: 'subscription' }],
    });
    expect(sourced(started.stack.apiEnvFile)['MODEL_BROKER_DESTINATIONS']).toContain(
      started.stack.runner.origin,
    );
  });

  it('makes its own runner key when none is set, and never prints it', async () => {
    const w = fresh();
    const started = await start(w, { OPS_LOCAL_AGENT_KEY: undefined });
    if (!started.ok) throw new Error(started.code);
    const [filed] = JSON.parse(readFileSync(started.stack.credentialsFile, 'utf8')) as {
      value: string;
    }[];
    expect(filed?.value).toMatch(/^[0-9a-f]{48}$/u);
    expect(printed.join('\n')).not.toContain(filed?.value);
  });

  it('listens on OPS_LOCAL_AGENT_PORT when set, and tells the owner to restart the API', async () => {
    const w = fresh();
    const port = await freePort();
    const started = await start(w, { OPS_LOCAL_AGENT_PORT: String(port) });
    if (!started.ok) throw new Error(started.code);
    expect(started.stack.runner.origin).toBe(`http://127.0.0.1:${String(port)}`);
    expect(printed.join('\n')).toContain(`(. '${started.stack.apiEnvFile}' && pnpm api:up)`);
  });

  it('a second start on a live home is refused, the filed key still the one the runner serves', async () => {
    const w = fresh();
    const first = await start(w);
    if (!first.ok) throw new Error(first.code);
    const filed = readFileSync(first.stack.credentialsFile, 'utf8');
    const second = await start(w, { OPS_LOCAL_AGENT_KEY: `other-${RUNNER_KEY}` });
    expect(second).toMatchObject({ ok: false, code: 'LOCAL_HOME_IN_USE' });
    expect(readFileSync(first.stack.credentialsFile, 'utf8')).toBe(filed);
  });

  it('replaces an old credentials file that anyone can read with a private regular file', async () => {
    const w = fresh();
    const file = join(w.agentHome, 'credentials.json');
    writeFileSync(file, 'old', { mode: 0o644 });
    expect(lstatSync(file).mode & 0o777).toBe(0o644);
    const started = await start(w);
    if (!started.ok) throw new Error(started.code);
    expect(lstatSync(file).isFile()).toBe(true);
    expect(lstatSync(file).mode & 0o777).toBe(0o600);
  });

  it('replaces a credentials file left at 0644, and never writes through a symlink there', async () => {
    const w = fresh();
    const elsewhere = join(w.userHome, 'elsewhere.json');
    writeFileSync(elsewhere, 'untouched');
    w.write('api.env', 'old');
    symlinkSync(elsewhere, join(w.agentHome, 'credentials.json'));
    const started = await start(w);
    if (!started.ok) throw new Error(started.code);
    expect(readFileSync(elsewhere, 'utf8')).toBe('untouched');
    expect(statSync(started.stack.credentialsFile).mode & 0o777).toBe(0o600);
    expect(statSync(started.stack.apiEnvFile).mode & 0o777).toBe(0o600);
  });
});
