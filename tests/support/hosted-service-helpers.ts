// SPDX-License-Identifier: AGPL-3.0-only
import { createHmac } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import { expect } from 'vitest';

export type Docker = (
  args: string[],
  input?: string,
  env?: NodeJS.ProcessEnv,
) => {
  status: number | null;
  stdout: string;
  stderr: string;
};
export function startService(
  docker: Docker,
  db: string,
  name: string,
  image: string,
  label: string,
  env: NodeJS.ProcessEnv,
): void {
  const keys = Object.keys(env);
  expect(
    docker(
      [
        'run',
        '--detach',
        '--label',
        label,
        '--name',
        name,
        '--network',
        `container:${db}`,
        ...keys.flatMap((key) => ['--env', key]),
        image,
      ],
      undefined,
      env,
    ).status,
  ).toBe(0);
}

export function token(secret: string, claims: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(
    JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 300, ...claims }),
  ).toString('base64url');
  return `${header}.${body}.${createHmac('sha256', secret).update(`${header}.${body}`).digest('base64url')}`;
}

export async function until(check: () => boolean | Promise<boolean>): Promise<void> {
  for (let i = 0; i < 120; i++) {
    // oxlint-disable-next-line no-await-in-loop -- bounded real service readiness/response poll
    if (await check()) return;
    // oxlint-disable-next-line no-await-in-loop
    await pause(500);
  }
  throw new Error('hosted real service did not reach the expected state');
}
