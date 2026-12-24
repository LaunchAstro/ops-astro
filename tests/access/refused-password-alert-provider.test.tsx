// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
//
// #1452 against the real login provider: the pinned GoTrue
// `tests/api/c40-password-set-provider-containers.mjs` starts (it sets
// C40_AUTH_URL; without it this skips). The real sign-in page posts real wrong
// passwords to it, and the composed API hears of each refusal and raises the
// alert. An address nobody holds reads the same as one somebody does, and a
// right password counts nothing.

import { randomBytes, randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDetector } from '../../apps/api/alerts/detect.ts';
import { composeApi } from '../../apps/api/server.ts';
import { SignIn } from '../../apps/web/src/screens/SignIn.tsx';
import { connect, connectAsAdmin } from '../../packages/core-records/src/index.ts';
import { runtimeKeys } from '../../packages/core-runtime/src/index.ts';
import { mount, settle, type Mounted } from '../surfaces/mount.tsx';

const issuer = process.env['C40_AUTH_URL'];
/** Nothing listens here: a report that looked anything up would fail. */
const NOWHERE = 'postgres://app:refused@127.0.0.1:1/none';
const PASSWORD = 'a made-up right password 7c1e';

const live: Mounted[] = [];
afterEach(async () => {
  for (const view of live.splice(0)) await view.unmount(); // eslint-disable-line no-await-in-loop -- one act() at a time
});

/** The composed API with the real detector, and the page's fetch to it and to the provider. */
function world() {
  const raised: string[] = [];
  const counted: string[] = [];
  const detector = createDetector((kind) => raised.push(kind));
  const { app } = composeApi({
    database: connect(NOWHERE),
    admin: connectAsAdmin(NOWHERE),
    signIn: { issuer: issuer ?? '', keySetUrl: `${issuer}/.well-known/jwks.json` },
    keys: runtimeKeys({
      DELEGATION_CREDENTIAL_KEY_ID: 'test/refused@1',
      DELEGATION_CREDENTIAL_KEYS: `test/refused@1:${randomBytes(32).toString('base64url')}`,
    }),
    alerts: {
      observe: (signal) => {
        counted.push(signal.kind);
        detector.observe(signal);
      },
      fault: async () => await Promise.resolve(),
      settled: async () => await Promise.resolve(),
    },
  });
  const granted: number[] = [];
  const answers: { readonly status: number; readonly text: string }[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.startsWith(String(issuer))) {
      const response = await globalThis.fetch(url, init);
      granted.push(response.status);
      return response;
    }
    const { method, headers, body } = init ?? {};
    const response = await app.fetch(
      new Request(`http://api.test${url}`, {
        method: method ?? 'GET',
        headers: headers ?? {},
        body: body ?? null,
      }),
    );
    if (url === '/api/session/refused') {
      answers.push({ status: response.status, text: await response.clone().text() });
    }
    return response;
  };
  return { fetch, granted, answers, counted, raised };
}

/** Signs in on the page and waits until it asks for the credentials again. */
async function attempt(view: Mounted, email: string, password: string): Promise<void> {
  await view.type('[id="signin-email"]', email);
  await view.type('[id="signin-password"]', password);
  await view.click('form.signin__form button[type="submit"]');
  for (let tries = 0; tries < 200; tries += 1) {
    await settle(); // eslint-disable-line no-await-in-loop -- one look at a time
    if (view.find('[id="signin-password-error"]') !== null) return;
    // eslint-disable-next-line no-await-in-loop -- the provider is on the network
    await new Promise((resolve) => {
      setTimeout(resolve, 25);
    });
  }
  expect.fail('the page never answered');
}

describe.skipIf(issuer === undefined)('refused passwords at the real provider', () => {
  it('five wrong passwords raise the alert, known address or not, and a right one counts nothing', async () => {
    const known = `known-${randomUUID()}@example.test`;
    const signUp = await fetch(`${issuer}/signup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: known, password: PASSWORD }),
    });
    expect(signUp.status).toBe(200);
    const seen = [];
    for (const email of [known, `nobody-${randomUUID()}@example.test`]) {
      const { fetch: via, granted, answers, counted, raised } = world();
      const open = async () => {
        const view = await mount(
          <SignIn
            gotrueUrl={issuer ?? ''}
            apiOrigin=""
            fetch={via}
            ended={null}
            build={null}
            onSignedIn={() => {}}
          />,
        );
        live.push(view);
        return view;
      };
      if (email === known) {
        // eslint-disable-next-line no-await-in-loop -- the control comes first
        await attempt(await open(), email, PASSWORD);
        expect(granted.splice(0)[0]).toBe(200);
        expect(counted).toEqual([]);
      }
      // eslint-disable-next-line no-await-in-loop -- one submit at a time
      for (let n = 0; n < 4; n += 1) await attempt(await open(), email, 'wrong');
      // eslint-disable-next-line no-await-in-loop -- the page does not wait for its reports
      await vi.waitFor(() => expect(answers).toHaveLength(4));
      expect(raised).toEqual([]);
      // eslint-disable-next-line no-await-in-loop -- as above
      await attempt(await open(), email, 'wrong');
      // eslint-disable-next-line no-await-in-loop -- as above
      await vi.waitFor(() => expect(answers).toHaveLength(5));
      expect(raised).toEqual(['refused-passwords']);
      expect(granted).toEqual([400, 400, 400, 400, 400]);
      seen.push(answers);
    }
    expect(seen[0]).toEqual(seen[1]);
    expect(seen[0]).toEqual(Array.from({ length: 5 }, () => ({ status: 204, text: '' })));
  });
});
