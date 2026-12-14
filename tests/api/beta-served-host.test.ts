// SPDX-License-Identifier: AGPL-3.0-only
//
// The beta site's host (#3284): the same environment's settings serve a second
// host, `BETA_SERVED_HOST`, when the Host header and the URL both name it.
// Everything else the S0-6 entry refuses stays refused 421 (a deployment's
// generated address, a spoofed forwarding header, a near-miss spelling, a
// request naming one host in its header and the other in its URL). A request
// on the beta host never runs the recovery pass, so the background work on the
// shared live database stays with the code the environment's own host serves.

import { randomBytes } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createFunctionHandler } from '../../apps/api/function.ts';
import { ISSUER } from './fixture.ts';

const HOST = 'ops.example.test';
const BETA = 'beta.ops.example.test';
const NO_STORE = 'private, no-store';
/** Nothing listens here: an answer that needed the database would fail. */
const NOWHERE = 'postgres://app:beta-canary-91d2@127.0.0.1:1/none';
const KEY_ID = 'test/beta-served-host@1';

type Settings = Record<string, string | undefined>;

const settings: Settings = {
  DELEGATION_CREDENTIAL_KEY_ID: KEY_ID,
  DELEGATION_CREDENTIAL_KEYS: `${KEY_ID}:${randomBytes(32).toString('base64url')}`,
  DATABASE_URL: NOWHERE,
  DATABASE_LOOKUP_URL: NOWHERE,
  GOTRUE_URL: ISSUER,
  SERVED_HOST: HOST,
  BETA_SERVED_HOST: BETA,
};

function request(host: string, urlHost = host, headers: Record<string, string> = {}): Request {
  const all = new Headers(headers);
  all.set('host', host);
  return new Request(`https://${urlHost}/api/health`, { headers: all });
}

function startProblem(over: Settings): string {
  try {
    createFunctionHandler({ ...settings, ...over });
  } catch (error) {
    return (error as Error).message;
  }
  return '';
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('#3284 the function entry also answers the beta host', () => {
  answersBothHosts();
  refusedWithoutSetting();
  refusedAtStart();
  noRecoveryPassOnBeta();
});

function answersBothHosts() {
  it('answers the beta host and its own, and refuses every other host with 421, reading nothing', async () => {
    const handle = createFunctionHandler(settings);
    for (const host of [BETA, BETA.toUpperCase(), HOST]) {
      // oxlint-disable-next-line no-await-in-loop -- each host named on its own line
      const answered = await handle(request(host));
      expect(answered.status, host).toBe(503);
      // oxlint-disable-next-line no-await-in-loop -- as above
      const body = await answered.text();
      expect(JSON.parse(body), host).toMatchObject({ database: 'unreachable' });
      expect(body).not.toContain('beta-canary-91d2');
    }
    const refused: readonly Request[] = [
      request('ops-a1b2c3d4e.vercel.app'),
      request(`${BETA}.`),
      request(`${BETA}:443`),
      request(`x${BETA}`),
      request(`${BETA}.evil.test`),
      // One host in the header and the other in the URL is neither.
      request(BETA, HOST),
      request(HOST, BETA),
      // A forwarding header naming the beta host changes nothing.
      request('ops-a1b2c3d4e.vercel.app', 'ops-a1b2c3d4e.vercel.app', { 'x-forwarded-host': BETA }),
    ];
    for (const one of refused) {
      // oxlint-disable-next-line no-await-in-loop -- each request on its own line
      const response = await handle(one);
      const name = `${one.headers.get('host')} ${one.url}`;
      expect(response.status, name).toBe(421);
      expect(response.headers.get('cache-control'), name).toBe(NO_STORE);
      // oxlint-disable-next-line no-await-in-loop -- as above
      expect(await response.text(), name).toBe('');
    }
  });
}

function refusedWithoutSetting() {
  it('without the setting, the beta host is refused like any other', async () => {
    for (const value of [undefined, '']) {
      const handle = createFunctionHandler({ ...settings, BETA_SERVED_HOST: value });
      // oxlint-disable-next-line no-await-in-loop -- each value on its own line
      expect((await handle(request(BETA))).status, String(value)).toBe(421);
    }
  });
}

function refusedAtStart() {
  it('refuses to start on a malformed beta host, or one equal to its own, naming the setting and never the value', () => {
    for (const value of [
      `https://${BETA}`,
      `${BETA}/api`,
      `${BETA}:443`,
      HOST,
      HOST.toUpperCase(),
    ]) {
      const problem = startProblem({ BETA_SERVED_HOST: value });
      expect(problem, value).toContain('BETA_SERVED_HOST');
      expect(problem, value).not.toContain(BETA);
      expect(problem, value).not.toContain('beta-canary-91d2');
    }
  });
}

function noRecoveryPassOnBeta() {
  it('never runs the recovery pass for a request on the beta host', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const passLines = () =>
      errors.mock.calls.filter((call) => String(call[0]).startsWith('api: reconciliation pass:'));
    const handle = createFunctionHandler({ ...settings, RECOVERY_BUSINESS_KEYS: 'alpha' });
    expect((await handle(request(BETA))).status).toBe(503);
    expect(passLines()).toHaveLength(0);
    // The control: the same entry on its own host runs the pass, which fails on the unreachable database.
    expect((await handle(request(HOST))).status).toBe(503);
    expect(passLines().length).toBeGreaterThan(0);
  }, 15_000);
}
