// SPDX-License-Identifier: AGPL-3.0-only
//
// C80 hostile provider, the source-control and hosting paths: one catalogued
// call meeting a hostile answer, an unlisted destination, undeclared
// parameters and a planted credential canary.

import { describe, expect, it, vi } from 'vitest';
import {
  SITE_OPERATIONS,
  callConnector,
  type ConnectorResult,
  type Transport,
  type TransportRequest,
} from '../../packages/core-connectors/src/index.ts';

const publishRegistration = SITE_OPERATIONS.find(
  (entry) => entry.declaration.operation_name === 'site.publish',
)!;

function httpOf(answer: Awaited<ReturnType<Transport>>): Transport & { seen: TransportRequest[] } {
  const seen: TransportRequest[] = [];
  return Object.assign(
    (request: TransportRequest) => {
      seen.push(request);
      return Promise.resolve(answer);
    },
    { seen },
  );
}

const json = (body: unknown, status = 200) => ({
  kind: 'answer' as const,
  status,
  headers: { 'content-type': 'application/json' },
  body: new TextEncoder().encode(JSON.stringify(body)),
});

const deps = (transport: Transport, recorded: string[] = []) => ({
  transport,
  resolve: () => Promise.resolve(['140.82.112.6']),
  credential: () => Promise.resolve('canary-token-C80-never-shown'),
  record: (code: string) => recorded.push(code),
});

const params = {
  repository: 'agency/site',
  path: 'src/pages/about.astro',
  branch: 'main',
  sha: 'blob-before',
  content: 'PHA+',
  message: 'Live correction',
};

const hostileAnswers = [
  [
    'a redirect',
    {
      kind: 'answer',
      status: 307,
      headers: { location: 'https://evil.example.net/' },
      body: new Uint8Array(),
    },
    'PROVIDER_REDIRECT_REFUSED',
  ],
  ['a timeout', { kind: 'timeout' }, 'PROVIDER_TIMEOUT'],
  ['an oversized body', { kind: 'oversized' }, 'PROVIDER_RESPONSE_OVERSIZED'],
  [
    'a malformed body',
    {
      kind: 'answer',
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: new TextEncoder().encode('{"merged":'),
    },
    'PROVIDER_RESPONSE_MALFORMED',
  ],
  [
    'a schema mismatch',
    json({ content: { sha: 'blob-after' }, commit: { sha: 1 } }),
    'PROVIDER_RESPONSE_SCHEMA',
  ],
  [
    'a wrong content type',
    {
      kind: 'answer',
      status: 200,
      headers: { 'content-type': 'text/html' },
      body: new TextEncoder().encode('<p>'),
    },
    'PROVIDER_RESPONSE_MALFORMED',
  ],
] as const;

describe('C80 hostile provider (source control and hosting paths)', () => {
  it('returns only the declared response fields from a well-formed answer', async () => {
    const transport = httpOf(
      json({
        content: { sha: 'blob-after' },
        commit: { sha: 'def456' },
        message: 'ok',
        token: 'leak',
      }),
    );
    const result = await callConnector(publishRegistration, params, deps(transport));
    expect(result).toEqual({
      kind: 'ok',
      value: { 'content.sha': 'blob-after', 'commit.sha': 'def456' },
    });
    expect(transport.seen[0]?.url.hostname).toBe(publishRegistration.connector.host);
  });
});

describe('C80 hostile provider (source control and hosting paths)', () => {
  it.each(hostileAnswers)(
    'a write meeting %s is unknown, recorded, never success',
    async (_name, answer, code) => {
      const recorded: string[] = [];
      const result = await callConnector(
        publishRegistration,
        params,
        deps(httpOf(answer as never), recorded),
      );
      expect(result).toEqual({ kind: 'unknown', code });
      expect(recorded).toEqual([code]);
    },
  );
});

describe('C80 hostile provider (source control and hosting paths)', () => {
  it('refuses an unlisted destination before any connection', async () => {
    const transport = httpOf(json({}));
    const moved = {
      ...publishRegistration,
      connector: { ...publishRegistration.connector, host: 'api.evil.example.net' },
    };
    expect(await callConnector(moved, params, deps(transport))).toEqual({
      kind: 'refused',
      code: 'DESTINATION_NOT_LISTED',
    });
    expect(transport.seen).toHaveLength(0);
  });

  it('never sends a credential to a host other than the one that credential belongs to', async () => {
    const transport = httpOf(json({}));
    const crossed = {
      ...publishRegistration,
      connector: { ...publishRegistration.connector, host: 'api.vercel.com' },
    };
    expect(await callConnector(crossed, params, deps(transport))).toEqual({
      kind: 'refused',
      code: 'CREDENTIAL_HOST_MISMATCH',
    });
    expect(transport.seen).toHaveLength(0);
  });

  it('refuses a provider address on a private network before any connection', async () => {
    const transport = httpOf(json({}));
    const result = await callConnector(publishRegistration, params, {
      ...deps(transport),
      resolve: () => Promise.resolve(['10.0.0.1']),
    });
    expect(result).toEqual({ kind: 'refused', code: 'DESTINATION_ADDRESS_DENIED' });
    expect(transport.seen).toHaveLength(0);
  });

  it.each(['3fff::1', '5f00::1'])(
    'refuses a non-global IPv6 provider address before any connection: %s',
    async (address) => {
      const transport = httpOf(json({}));
      const result = await callConnector(publishRegistration, params, {
        ...deps(transport),
        resolve: () => Promise.resolve([address]),
      });
      expect(result).toEqual({ kind: 'refused', code: 'DESTINATION_ADDRESS_DENIED' });
      expect(transport.seen).toHaveLength(0);
    },
  );
});

describe('C80 hostile provider (source control and hosting paths)', () => {
  it('refuses a parameter the operation does not declare, and one that would climb the path', async () => {
    const transport = httpOf(json({}));
    expect(
      await callConnector(publishRegistration, { ...params, extra: 'x' }, deps(transport)),
    ).toEqual({ kind: 'refused', code: 'PARAMETER_NOT_DECLARED' });
    expect(
      await callConnector(
        publishRegistration,
        { ...params, repository: '../../orgs' },
        deps(transport),
      ),
    ).toEqual({ kind: 'refused', code: 'PARAMETER_INVALID' });
    expect(transport.seen).toHaveLength(0);
  });

  it('takes the repository as exactly owner and name, so the credential cannot reach another path', async () => {
    const transport = httpOf(json({ content: { sha: 'blob-after' }, commit: { sha: 'def456' } }));
    const results = await Promise.all(
      ['other-org/other-repo/git/refs', 'site', 'agency/site/'].map((repository) =>
        callConnector(publishRegistration, { ...params, repository }, deps(transport)),
      ),
    );
    for (const result of results)
      expect(result).toEqual({ kind: 'refused', code: 'PARAMETER_INVALID' });
    expect(transport.seen).toHaveLength(0);
  });

  it('never lets the credential reach a result, a record or an error', async () => {
    const recorded: string[] = [];
    const answers = [
      json({ message: 'canary-token-C80-never-shown' }, 401),
      { kind: 'failed' } as const,
      json({ content: { sha: 'blob-after' }, commit: { sha: 'canary-token-C80-never-shown' } }),
    ];
    const results: ConnectorResult[] = await Promise.all(
      answers.map((answer) =>
        callConnector(publishRegistration, params, deps(httpOf(answer), recorded)),
      ),
    );
    const shown = JSON.stringify({ results, recorded });
    expect(shown).not.toContain('canary-token-C80-never-shown');
  });
});

describe('C80 the guarded provider call', () => {
  const canary = 'canary-token-C80-never-shown';

  it('a credential echoed in a declared string field cannot escape', async () => {
    const recorded: string[] = [];
    const transport = httpOf(json({ content: { sha: 'blob-after' }, commit: { sha: canary } }));
    const result = await callConnector(publishRegistration, params, deps(transport, recorded));
    // The provider did get the credential, so the search below is not vacuous.
    expect(transport.seen[0]?.headers['authorization']).toBe(`Bearer ${canary}`);
    // A boolean, so a failure never prints the credential.
    expect(JSON.stringify({ result, recorded }).includes(canary)).toBe(false);
    expect(result).toEqual({ kind: 'unknown', code: 'PROVIDER_CREDENTIAL_ECHOED' });
    expect(recorded).toEqual(['PROVIDER_CREDENTIAL_ECHOED']);
  });

  it('the provider deadline also bounds DNS preparation', async () => {
    const { timeoutMs } = publishRegistration.connector;
    vi.useFakeTimers();
    try {
      const stalled = httpOf(json({ content: { sha: 'blob-after' }, commit: { sha: 'def456' } }));
      const pending = callConnector(publishRegistration, params, {
        ...deps(stalled),
        resolve: () => new Promise<readonly string[]>(() => {}),
      });
      await vi.advanceTimersByTimeAsync(timeoutMs + 1);
      const settled = await Promise.race([pending, Promise.resolve('still pending')]);
      expect({ settled, sent: stalled.seen.length }).toEqual({
        settled: { kind: 'refused', code: 'PROVIDER_TIMEOUT' },
        sent: 0,
      });
      // One deadline: a slow answer leaves the transport only what remains of it.
      const slow = httpOf(json({ content: { sha: 'blob-after' }, commit: { sha: 'def456' } }));
      const call = callConnector(publishRegistration, params, {
        ...deps(slow),
        resolve: () =>
          new Promise<readonly string[]>((answer) => {
            setTimeout(() => answer(['140.82.112.6']), 4_000);
          }),
      });
      await vi.advanceTimersByTimeAsync(4_000);
      await call;
      expect(slow.seen[0]?.timeoutMs).toBe(timeoutMs - 4_000);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('C80 the guarded provider call', () => {
  it('source reads send the declared pinned ref', async () => {
    const read = SITE_OPERATIONS.find(
      (entry) => entry.declaration.operation_name === 'site.source.read',
    )!;
    const transport = httpOf(json({ sha: 'abc', content: 'PHA+', encoding: 'base64' }));
    const at = (ref: string) =>
      callConnector(
        read,
        { repository: 'agency/site', path: 'src/pages/about.astro', ref },
        deps(transport),
      );
    expect((await at('approved/branch')).kind).toBe('ok');
    expect((await at('main')).kind).toBe('ok');
    expect(transport.seen.map((sent) => sent.url.searchParams.get('ref'))).toEqual([
      'approved/branch',
      'main',
    ]);
    expect(transport.seen[0]?.body).toBeUndefined();
  });
});
