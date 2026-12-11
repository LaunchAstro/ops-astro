// SPDX-License-Identifier: AGPL-3.0-only
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { createCloudMailHandler } from '../../apps/mail/handler.ts';
import { cloudResend } from '../../apps/mail/resend.ts';
import { addressOnDomain, cloudMailSettings } from '../../apps/mail/cloud-settings.ts';

const trigger = randomBytes(32).toString('base64url');
const signing = randomBytes(32);
const from = 'notifications@example.test';

it('the trigger accepts only a fixed empty tick, never recipients, mode switches or query flags', async () => {
  let calls = 0;
  const handler = createCloudMailHandler({
    triggerSecret: trigger,
    webhookSecret: `whsec_${signing.toString('base64')}`,
    from,
    run: async () => {
      calls += 1;
      await Promise.resolve();
    },
    event: async () => {
      await Promise.reject(new Error('unexpected hook'));
    },
  });
  for (const [path, body, key] of [
    ['/ops-mail/tick', '{}', 'wrong'],
    ['/ops-mail/tick?live=true', '{}', trigger],
    ['/ops-mail/tick', '{"to":"someone@example.test"}', trigger],
    ['/ops-mail/live', '{}', trigger],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- assert each rejected call leaves the send counter unchanged
    const response = await handler(
      new Request(`https://example.test${path}`, {
        method: 'POST',
        body,
        headers: { authorization: `Bearer ${key}` },
      }),
    );
    expect(response.status).not.toBe(204);
  }
  expect(calls).toBe(0);
  expect(
    (
      await handler(
        new Request('https://example.test/ops-mail/tick', {
          method: 'POST',
          body: '{}',
          headers: { authorization: `Bearer ${trigger}` },
        }),
      )
    ).status,
  ).toBe(204);
  expect(calls).toBe(1);
});

it('a hook must be signed over its original bytes and belong to this product', async () => {
  let calls = 0;
  const handler = createCloudMailHandler({
    triggerSecret: trigger,
    webhookSecret: `whsec_${signing.toString('base64')}`,
    from,
    run: async () => {
      await Promise.reject(new Error('unexpected tick'));
    },
    event: async () => {
      calls += 1;
      await Promise.resolve();
    },
  });
  const body = JSON.stringify({ type: 'email.delivered', data: { email_id: randomUUID(), from } });
  const id = 'msg_test';
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const signature = createHmac('sha256', signing)
    .update(`${id}.${timestamp}.${body}`)
    .digest('base64');
  const headers = {
    'svix-id': id,
    'svix-timestamp': timestamp,
    'svix-signature': `v1,${signature}`,
  };
  expect(
    (
      await handler(
        new Request('https://example.test/ops-mail/events', {
          method: 'POST',
          body: body + ' ',
          headers,
        }),
      )
    ).status,
  ).toBe(401);
  expect(calls).toBe(0);
  expect(
    (
      await handler(
        new Request('https://example.test/ops-mail/events', { method: 'POST', body, headers }),
      )
    ).status,
  ).toBe(204);
  expect(calls).toBe(1);
});

it('two provider attempts carry identical bytes and key, with redirects disabled', async () => {
  const requests: { url: string; init: RequestInit | undefined }[] = [];
  const provider = cloudResend('fake-test-key', randomUUID(), async (url, init) => {
    requests.push({ url: String(url), init });
    return await Promise.resolve(
      new Response(JSON.stringify({ id: 'message-one' }), { status: 200 }),
    );
  });
  const id = randomUUID();
  const payload = JSON.stringify({ to: ['made-up@example.test'] });
  expect(await provider.send(payload, id, Date.now() + 5000)).toEqual({
    kind: 'accepted',
    messageId: 'message-one',
  });
  await provider.send(payload, id, Date.now() + 5000);
  expect(requests.map((entry) => entry.url)).toEqual([
    'https://api.resend.com/emails',
    'https://api.resend.com/emails',
  ]);
  expect(
    requests.every((entry) => entry.init?.redirect === 'error' && entry.init.body === payload),
  ).toBe(true);
  expect(new Headers(requests[0]?.init?.headers).get('idempotency-key')).toBe(
    new Headers(requests[1]?.init?.headers).get('idempotency-key'),
  );
});

it('lost, malformed and oversized answers remain uncertain; secrets never enter the result', async () => {
  const key = randomBytes(32).toString('base64url');
  for (const request of [
    async () => {
      await Promise.reject(new Error(key));
      return new Response();
    },
    async () => await Promise.resolve(new Response(JSON.stringify({ id: 'one', secret: key }))),
    async () => await Promise.resolve(new Response('x'.repeat(5000))),
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- each failure owns its fake provider
    const result = await cloudResend(key, randomUUID(), request).send(
      '{}',
      randomUUID(),
      Date.now() + 5000,
    );
    expect(result).toEqual({ kind: 'uncertain' });
    expect(JSON.stringify(result)).not.toContain(key);
  }
});

it('the cloud configuration refuses old product domains before opening any connection', () => {
  expect(() => cloudMailSettings({ MAIL_APP_ORIGIN: 'https://old.example.test' })).toThrow(
    'MAIL_APP_ORIGIN is not approved',
  );
});

it.each([
  'exampleXtest',
  'send.example.test',
  'example.test.invalid',
  '.example.test',
  'example.tes',
])('the address check compares the full domain literally against %s', (domain) => {
  expect(addressOnDomain('MAIL_FROM', 'fixture@example.test', 'example.test')).toBe(
    'fixture@example.test',
  );
  expect(() => addressOnDomain('MAIL_FROM', 'fixture@example.test', domain)).toThrow(
    'approved Agency domain',
  );
  expect(() => addressOnDomain('MAIL_FROM', 'example.test', 'example.test')).toThrow(
    'approved Agency domain',
  );
  expect(() => addressOnDomain('MAIL_FROM', '@example.test', 'example.test')).toThrow(
    'approved Agency domain',
  );
});
