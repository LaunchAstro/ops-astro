// SPDX-License-Identifier: AGPL-3.0-only
/* eslint-disable max-lines -- the closed list of network sites grows one reviewed line at a time */
//
// AW-01, the egress conformance proof: ten cases.
//
// A model call leaves the machine only from custody's process, only to a
// destination on custody's own list, and never by a redirect. The broker's
// process opens no connection for it (case 9 watches every client socket
// Node creates while a dispatch runs), and no product module outside the
// closed list below holds a network primitive (case 10, a scanner with its
// hostile cases). Any other network call fails this proof.

import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { parseDestinations } from '../../packages/core-custody/src/index.ts';
import { openCustodyWorld, type CustodyWorld } from './custody-world.ts';

const ROOT = resolve(import.meta.dirname, '../..');

/**
 * Every place product code may touch the network, and why. A new one is a
 * reviewed line here, never a quiet import.
 */
const NETWORK_SITES: Readonly<Record<string, string>> = {
  'packages/core-custody/src/egress.ts': 'the one outbound path of a model call',
  'packages/core-custody/src/custody.ts': "starts custody's own process",
  'packages/core-custody/src/object-send.ts':
    'the one outbound path of a media store call, on the addresses egress.ts checked and pinned',
  'packages/core-custody/src/egress-lookup.ts':
    "custody's one DNS lookup of a listed destination, bounded by the call's signal, every answer checked and pinned; it opens no socket",
  'packages/core-connectors/src/replay.ts':
    'the replay stand-in listens on loopback; it calls nothing',
  'packages/core-connectors/src/replay-faults.ts':
    "the replay stand-in's faults end its own loopback response's socket; it calls nothing",
  'packages/core-connectors/src/email-fake.ts':
    'the fake email provider listens on loopback; it calls nothing (AW-07b)',
  'apps/api/server.ts': "the API serves its own routes on loopback; `app.fetch` is Hono's handler",
  'apps/web/src/main.tsx': "the browser's own fetch, bound once at the composition root",
  'apps/web/src/App.tsx': "threads that fetch to the product's own API, same origin",
  'apps/web/src/app-props.ts': 'declares the type of the fetch App.tsx threads; it calls nothing',
  'apps/web/src/session/use-signed-in.ts':
    "threads that fetch to the held-address offer, the product's own API",
  'apps/web/src/screens/SignIn.tsx': "threads that fetch to the product's own sign-in route",
  'apps/web/src/screens/Enrol.tsx': "sends a link's token to the product's own enrol route",
  'apps/web/src/screens/ForgotPassword.tsx':
    'requests recovery at the fixed public API path, without cookies or redirects',
  'apps/web/src/screens/PasswordSet.tsx':
    "sends a first-password link's token and the new password to the product's own password route",
  'apps/web/src/screens/Legal.tsx':
    "threads the open route's fetch to the product's own public legal read; it calls nothing",
  'apps/web/src/session/sign-in-route.ts':
    "the sign-in's one transport: the product's own sign-in steps, cookie trade and ends, same origin",
  'apps/web/src/session/sign-in-steps.ts':
    'threads the sign-in fetch to the password grant and the commands client; it calls nothing',
  // Main's core after the slice's base (rebase onto 8eba5e6):
  'apps/cli/client.ts':
    "the CLI's and the worker's one transport to the product's own API (T2b), and sign-in fetch",
  'apps/cli/reference-import.ts':
    'PUTs reference file parts only to the object-store multipart URLs signed by the API, with redirects refused and a bounded timeout; no model call',
  'apps/api/identity.ts':
    'runs the local git once at process start to read its own checkout (T4); no network',
  'apps/web/src/operations/client.ts': "the browser calls the product's own API, same origin",
  'apps/web/src/session/sign-in.ts':
    "the browser signs in through the product's own API, same origin",
  'apps/web/src/session/password-grant.ts': 'the password grant, to the sign-in provider only',
  'apps/web/src/session/sign-in-again.ts':
    'signs out, at the sign-in provider, a new session the tab never adopted (C59)',
  // Batch 1's, taken at 5d3e129 (reviewed there):
  'apps/api/auth/jwks.ts':
    "reads the sign-in provider's published key set at its pinned address (S0-6b)",
  'apps/api/auth/supabase.ts': 'threads that key-set fetch to the verifier; it calls nothing',
  'apps/api/function.ts': "the hosted function hands each request to the API's own handler",
  'apps/mail/main.ts': "the mail unit's DNS read of the root's DMARC record; no key, no mail",
  'apps/trace-export/main.ts':
    'reads only whether an inspector is open, to refuse to start; it opens and calls nothing',
  'apps/web/build-stamp.ts': 'runs the local git once at build time to stamp the build; no network',
  'apps/web/src/held-address.tsx': "threads the page's fetch to the product's own API",
  'apps/local-agent/codex.ts': 'LA-1, laptop only: spawns `codex`, which calls its vendor',
  'apps/local-agent/runner.ts': "LA-1, laptop only: listens on loopback for custody's dispatch",
  'apps/local-agent/runner-listener.ts':
    'binds the local runner only to 127.0.0.1; startup opens no outbound connection',
  // C80: not a model call, so not via custody's broker; whether it should be is open for Sol.
  'packages/core-connectors/src/capture/transport.ts':
    "C80's pinned HTTPS transport: only to an address already checked, no redirect",
  // Main's, taken at the a352c11 join (reviewed in batch 2):
  'apps/api/auth/factors.ts':
    "the sign-in provider's second-factor calls at its one fixed address (C59)",
  'apps/api/auth-admin-client.ts':
    'recorded jobs to the auth issuer’s fixed HTTPS Edge Function, no redirect',
  'apps/auth-admin/password.ts':
    'one claimed password dispatch to the provider’s fixed admin user path, no redirect',
  // #4003:
  'apps/api/media-gate-client.ts':
    'store calls to the auth issuer’s fixed HTTPS media gate, no redirect and no second try',
  'apps/media-gate/send.ts':
    "the hosted media gate's signed store requests to the one HTTPS origin its settings name, no redirect",
  'apps/api/auth/logins.ts': "the sign-in provider's admin calls for an ended login (C58)",
  'apps/api/auth/provider-logins.ts':
    "names the `https` issuer C58's admin key is for; it calls nothing (a comment's word)",
  'apps/api/health/tracing.ts': "reads the tracing service's public health route (C34)",
  'apps/web/src/open-screens.tsx':
    "threads the page's fetch to the public legal page's reader, same origin (C81)",
  // #1620 P1a (re-cut of #1661):
  'packages/core-custody/src/token-lock.ts':
    'runs `/bin/ls` on the plan token directory and files to judge their ACL; no network',
  // #1620 P1b:
  'packages/core-custody/src/token-refresh.ts':
    "the plan token's one refresh request, to the token URL its holder was built with; no redirect (pinned by #1704)",
  // #1620 P2:
  'apps/model-agent/chatgpt-sign-in.ts':
    "the owner's plan sign-in on the M5: listens on 127.0.0.1 for its one callback, and fetches only its issuer's origin (pinned to https://auth.openai.com by the command); no redirect",
  // #2361 (the harness came in with #2205, f76785f): a developer command, imported by
  // no product entry, so never in a deployed bundle; on the owner's plan it goes through custody.
  'apps/agent-tests/harness.ts':
    "the agent test harness's replay turn: fetches only the replay fake it started itself, on 127.0.0.1, at the adapter's fixed path",
  'apps/web/src/screens/brand-voice/references/UploadPanel.tsx':
    "hands the browser's fetch to signed multipart reference uploads; it makes no direct call",
  'apps/web/src/screens/brand-voice/references/upload.ts':
    'PUTs reference parts to API-signed object URLs, with credentials omitted, redirects refused, and method and expiry checked',
  // #4004, the file scanner on the M5:
  'apps/file-scanner/gate.ts':
    'asks the auth issuer’s fixed HTTPS media gate for one read, and GETs that one HTTPS link; no redirect',
  'apps/file-scanner/engine.ts':
    'runs `docker exec` into the scanning container, which has no network, with a fixed command line',
};

const MODULES =
  'http|https|http2|net|tls|dgram|dns|child_process|cluster|worker_threads|undici|inspector';
const PRIMITIVES = [
  new RegExp(`['"\`]\\s*(?:node:)?(?:${MODULES})(?:/[a-z]+)?\\s*['"\`]`, 'u'),
  /(?<![\w$.])(?:fetch|XMLHttpRequest|WebSocket|EventSource)\s*\(/u,
  /\.\s*(?:fetch|XMLHttpRequest|WebSocket|EventSource)\b/u,
  /\[\s*['"`](?:fetch|XMLHttpRequest|WebSocket|EventSource)['"`]\s*\]/u,
  /new\s+(?:XMLHttpRequest|WebSocket|EventSource)\b/u,
];

/** Unicode escapes spelled out, then comments kept (a commented import is still read: it costs nothing to flag). */
function normalise(source: string): string {
  return source
    .replaceAll(/\\u\{([0-9a-f]+)\}/giu, (_, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16)),
    )
    .replaceAll(/\\u([0-9a-f]{4})/giu, (_, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16)),
    )
    .replaceAll(/\\x([0-9a-f]{2})/giu, (_, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16)),
    );
}

function holdsNetworkPrimitive(source: string): boolean {
  const text = normalise(source);
  return PRIMITIVES.some((pattern) => pattern.test(text));
}

function productSources(): readonly string[] {
  return execFileSync('git', ['ls-files', '--', 'packages', 'apps'], {
    cwd: ROOT,
    encoding: 'utf8',
  })
    .trim()
    .split('\n')
    .filter((file) => /\.(?:ts|tsx|mts|cts|js|mjs|cjs)$/u.test(file))
    .filter((file) => !/\.(?:test|spec)\./u.test(file));
}

let world: CustodyWorld;

beforeAll(async () => {
  world = await openCustodyWorld();
});

afterAll(async () => {
  await world?.close();
});

it('AW-01 egress 1: a listed destination is reached once, at the origin custody holds', async () => {
  world.provider.mode('answer');
  const before = world.provider.seen.length;
  const outcome = await world.custody.dispatch('replay_key', world.request());
  expect(outcome.kind === 'answered' && outcome.outbound.ok).toBe(true);
  expect(world.provider.seen.length).toBe(before + 1);
  expect(world.provider.seen.at(-1)?.path).toBe('/v1/complete');
});

it('AW-01 egress 2: a destination custody does not list is refused before any connection', async () => {
  const before = world.provider.seen.length;
  const outcome = await world.custody.dispatch(
    'replay_key',
    world.request({ destination: 'elsewhere' }),
  );
  expect(outcome.kind).toBe('refused');
  expect(world.provider.seen.length).toBe(before);
});

it('AW-01 egress 3: a redirect is never followed, to an unlisted host or any other', async () => {
  world.provider.mode('redirect');
  const before = world.provider.seen.length;
  const outcome = await world.custody.dispatch('replay_key', world.request());
  expect(outcome.kind === 'answered' && !outcome.outbound.ok && outcome.outbound.fault).toBe(
    'redirect',
  );
  expect(world.provider.seen.length).toBe(before + 1);
});

it('AW-01 egress 4: the caller cannot name a destination through the path', async () => {
  const before = world.provider.seen.length;
  for (const path of [
    '//203.0.113.9/v1/complete',
    'http://203.0.113.9/v1/complete',
    '/v1/../../etc',
    '/v1/complete?to=http://203.0.113.9',
    '/v1/%2F%2F203.0.113.9',
    '\t/v1/complete',
    '/v1/complete\n',
    '@203.0.113.9/v1',
  ]) {
    // eslint-disable-next-line no-await-in-loop
    const outcome = await world.custody.dispatch('replay_key', world.request({ path }));
    expect(outcome.kind === 'answered' && !outcome.outbound.ok && outcome.outbound.fault).toBe(
      'bad_path',
    );
  }
  expect(world.provider.seen.length).toBe(before);
});

it('AW-01 egress 5: an answer past the timeout ends at the timeout', async () => {
  world.provider.mode('slow');
  const outcome = await world.custody.dispatch('replay_key', world.request({ timeoutMs: 250 }));
  expect(outcome.kind === 'answered' && !outcome.outbound.ok && outcome.outbound.fault).toBe(
    'timeout',
  );
});

it('AW-01 egress 6: an answer past the size limit is cut off, not read to the end', async () => {
  world.provider.mode('oversized');
  const outcome = await world.custody.dispatch(
    'replay_key',
    world.request({ maxResponseBytes: 1024 }),
  );
  expect(outcome.kind === 'answered' && !outcome.outbound.ok && outcome.outbound.fault).toBe(
    'too_large',
  );
});

it('AW-01 egress 7: a metadata or link-local host is never a destination', () => {
  for (const origin of [
    'http://169.254.169.254',
    'http://[fd00:ec2::254]',
    'http://metadata.google.internal',
    'http://[fe80::1]',
    'http://0.0.0.0',
  ]) {
    const parsed = parseDestinations([{ key: 'bad', origin }]);
    expect(parsed.ok ? 'accepted' : parsed.code, origin).toMatch(
      /DESTINATION_(FORBIDDEN|MALFORMED)/u,
    );
  }
});

it('AW-01 egress 8: a destination is a bare http or https origin, nothing more', () => {
  for (const origin of [
    'file:///etc/passwd',
    'data:text/plain,x',
    'ftp://example.test',
    'https://user:secret@example.test',
    'https://example.test/v1',
    'https://example.test?x=1',
    'https://EXAMPLE.test',
    ' https://example.test',
  ]) {
    expect(parseDestinations([{ key: 'bad', origin }]).ok, origin).toBe(false);
  }
  expect(parseDestinations([{ key: 'good', origin: 'https://example.test' }]).ok).toBe(true);
  expect(
    parseDestinations([
      { key: 'twice', origin: 'https://example.test' },
      { key: 'twice', origin: 'https://example.test' },
    ]).ok,
  ).toBe(false);
});

it("AW-01 egress 9: the broker's process opens no connection while a dispatch runs", async () => {
  const sockets: string[] = [];
  const seen = (message: unknown): void => {
    const socket = (message as { socket?: { remoteAddress?: string } }).socket;
    sockets.push(String(socket?.remoteAddress ?? 'pending'));
  };
  subscribe('net.client.socket', seen);
  try {
    world.provider.mode('answer');
    const outcome = await world.custody.dispatch('replay_key', world.request());
    expect(outcome.kind === 'answered' && outcome.outbound.ok).toBe(true);
  } finally {
    unsubscribe('net.client.socket', seen);
  }
  expect(sockets).toEqual([]);
  // The channel is live: a connection made here is seen.
  subscribe('net.client.socket', seen);
  try {
    await fetch(`${world.provider.origin}/v1/complete`, { method: 'POST', body: '{}' });
  } finally {
    unsubscribe('net.client.socket', seen);
  }
  expect(sockets.length).toBeGreaterThan(0);
});

it('AW-01 egress 10: no product module outside the closed list holds a network primitive', () => {
  const holding = productSources().filter((file) =>
    holdsNetworkPrimitive(readFileSync(resolve(ROOT, file), 'utf8')),
  );
  expect(holding.toSorted()).toEqual(Object.keys(NETWORK_SITES).toSorted());
});

const caught = [
  "import { request } from 'node:http';",
  'import { request } from "https";',
  'import net from `net`;',
  "const m = await import ( 'node:net' );",
  "const m = await import(\t'node:tls'\t);",
  "const c = require('child_process');",
  "import { connect } from 'node:http2';",
  "import { Agent } from 'undici';",
  "import dns from 'node:dns/promises';",
  'await fetch(url);',
  'await globalThis.fetch(url);',
  "await globalThis['fetch'](url);",
  'await globalThis [ "fetch" ] (url);',
  'await \\u0066etch(url);',
  "import x from 'node:\\u0068ttp';",
  'new WebSocket(url);',
  'new XMLHttpRequest();',
  '// import { request } from "node:http";',
  "/* require('net') */",
];
const clean = [
  "import { readFileSync } from 'node:fs';",
  'const prefetch = 1;',
  'function fetched() {}',
  "const word = 'network';",
  "import { x } from './http-shape.ts';",
];

it.each(caught)('flags %s', (source) => {
  expect(holdsNetworkPrimitive(source)).toBe(true);
});

it.each(clean)('passes %s', (source) => {
  expect(holdsNetworkPrimitive(source)).toBe(false);
});
