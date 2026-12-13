// SPDX-License-Identifier: AGPL-3.0-only
import { spawnSync } from 'node:child_process';
import { expect, it } from 'vitest';

function checked(values: readonly string[], secret = 'fixture-research-secret-1234567890') {
  const script = `
    import { researchEcho } from './packages/core-custody/src/research-echo.ts';
    const credential = { scheme: 'bearer', value: ${JSON.stringify(secret)} };
    process.stdout.write(String(researchEcho(${JSON.stringify(values)}, credential)));
  `;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    encoding: 'utf8',
    timeout: 1500,
  });
  return { status: child.status, output: child.stdout, timedOut: child.error !== undefined };
}

it('ten full research results complete the echo check without enumerating field permutations', () => {
  const values = Array.from({ length: 30 }, (_, n) => `Ordinary source content ${String(n)}.`);
  expect(checked(values)).toEqual({ status: 0, output: 'false', timedOut: false });
});
it.each([
  ['fixture-research-', 'secret-', '1234567890'],
  ['secret-', '1234567890', 'fixture-research-'],
  ['fixture-research-secr%6', '5t-1234567890'],
  ['Zml4dHVyZS1yZXNlYXJjaC0=', 'c2VjcmV0LQ==', 'MTIzNDU2Nzg5MA=='],
])('a research answer with credential pieces is withheld whole', (...values) => {
  expect(checked(values)).toEqual({ status: 0, output: 'true', timedOut: false });
});
it('a partial credential and ordinary text remain available', () => {
  expect(checked(['fixture-research-', 'ordinary passage', '123456789'])).toEqual({
    status: 0,
    output: 'false',
    timedOut: false,
  });
});
