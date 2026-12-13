// SPDX-License-Identifier: AGPL-3.0-only
import { existsSync } from 'node:fs';
import { Server } from 'node:net';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { createRunner } from '../../apps/local-agent/runner.ts';
import { readSettings } from '../../apps/local-agent/settings.ts';
import { makeWorld } from './world.ts';

it('a bind error other than a taken port rejects and releases only its home', async () => {
  const w = makeWorld();
  const read = readSettings(w.env, w.userHome);
  if (!read.ok) throw new Error(read.code);
  const denied = Object.assign(new Error('bind denied'), { code: 'EACCES' });
  const bind = vi.spyOn(Server.prototype, 'listen').mockImplementationOnce(function (this: Server) {
    queueMicrotask(() => this.emit('error', denied));
    return this;
  });
  try {
    await expect(createRunner(read.settings, () => null)).rejects.toBe(denied);
    expect(existsSync(join(w.agentHome, 'runner.lock'))).toBe(false);
    bind.mockRestore();
    const runner = await createRunner(read.settings, () => null);
    await runner.close();
  } finally {
    bind.mockRestore();
    w.remove();
  }
});
