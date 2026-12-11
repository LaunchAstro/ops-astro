// SPDX-License-Identifier: AGPL-3.0-only
import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import { expect, it } from 'vitest';
import { createRunner, type Runner } from '../../apps/local-agent/runner.ts';
import { readSettings } from '../../apps/local-agent/settings.ts';
import { LOCAL_GPT_PATH } from '../../packages/core-connectors/src/index.ts';
import { makeWorld } from './world.ts';

it('starting the loopback listener opens no outbound connection', async () => {
  const w = makeWorld();
  let runner: Runner | undefined;
  let sockets = 0;
  const seen = (): void => {
    sockets += 1;
  };
  subscribe('net.client.socket', seen);
  try {
    const read = readSettings(w.env, w.userHome);
    if (!read.ok) throw new Error(read.code);
    runner = await createRunner(read.settings, () => null);
    expect(runner.host).toBe('127.0.0.1');
    expect(new URL(runner.origin).hostname).toBe('127.0.0.1');
    expect(sockets).toBe(0);
    // Prove the channel is live using only this test's own loopback listener.
    const response = await fetch(`${runner.origin}${LOCAL_GPT_PATH}`, {
      method: 'POST',
      body: '{}',
    });
    await response.arrayBuffer();
    expect(sockets).toBeGreaterThan(0);
    expect(response.status).toBe(401);
    expect(w.calls()).toHaveLength(0);
  } finally {
    unsubscribe('net.client.socket', seen);
    await runner?.close();
    w.remove();
  }
});
