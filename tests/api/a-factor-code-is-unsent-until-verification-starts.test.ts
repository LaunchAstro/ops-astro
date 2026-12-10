// SPDX-License-Identifier: AGPL-3.0-only
/* oxlint-disable require-await -- Fetch fakes keep the asynchronous provider contract, including rejected promises. */
import { expect, it } from 'vitest';
import { createGoTrueFactors } from '../../apps/api/auth/factors.ts';

it.each([
  'bad-factor',
  'bad-challenge',
  'refused',
  'malformed',
  'oversized',
  'slow',
  'unreachable',
])('%s before verification is explicitly unsent and never sends the code', async (failure) => {
  const paths: string[] = [];
  const provider = createGoTrueFactors({
    baseUrl: 'http://provider.invalid',
    maxBytes: 128,
    fetch: async (input, init) => {
      paths.push(new URL(String(input)).pathname);
      expect(init?.body).toBe('{}');
      if (failure === 'slow') throw new DOMException('synthetic timeout', 'TimeoutError');
      if (failure === 'unreachable') throw new Error('synthetic transport failure');
      if (failure === 'refused') return Response.json({}, { status: 429 });
      if (failure === 'malformed') return new Response('not json');
      if (failure === 'oversized') return new Response('x'.repeat(129));
      return Response.json({ id: '../invalid-challenge' });
    },
  });
  expect(
    await provider.verify(
      'synthetic-bearer',
      failure === 'bad-factor' ? '../invalid' : 'factor-one',
      '123456',
    ),
  ).toEqual({ ok: false, fault: 'unsent' });
  expect(paths).toEqual(failure === 'bad-factor' ? [] : ['/factors/factor-one/challenge']);
});

it.each([
  ['refused', 'refused'],
  ['slow', 'slow'],
  ['unreachable', 'unreachable'],
  ['malformed', 'malformed'],
] as const)('a %s verification answer stays counted after dispatch', async (failure, fault) => {
  const paths: string[] = [];
  const provider = createGoTrueFactors({
    baseUrl: 'http://provider.invalid',
    fetch: async (input) => {
      const path = new URL(String(input)).pathname;
      paths.push(path);
      if (path.endsWith('/challenge')) return Response.json({ id: 'challenge-one' });
      if (failure === 'slow') throw new DOMException('synthetic timeout', 'TimeoutError');
      if (failure === 'unreachable') throw new Error('synthetic transport failure');
      return failure === 'refused' ? Response.json({}, { status: 429 }) : new Response('not json');
    },
  });
  expect(await provider.verify('synthetic-bearer', 'factor-one', '123456')).toEqual({
    ok: false,
    fault,
  });
  expect(paths).toEqual(['/factors/factor-one/challenge', '/factors/factor-one/verify']);
});
