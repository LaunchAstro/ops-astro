// SPDX-License-Identifier: AGPL-3.0-only

import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const CHECK = resolve('scripts/m5/model-agent-install-check.sh');
const MARKER = `planted-${randomUUID()}`;
const OLLAMA = {
  ref: 'ollama_key',
  kind: 'api_key',
  account: 'm5-ollama',
  destination: 'ollama',
  scheme: 'none',
};
const folders: string[] = [];

afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function check(text: string, mode = 0o600, listener = '127.0.0.1:11434') {
  const folder = mkdtempSync(join(tmpdir(), 'model-install-'));
  folders.push(folder);
  const bin = join(folder, 'bin');
  mkdirSync(bin);
  writeFileSync(
    join(bin, 'lsof'),
    `#!/bin/sh\nprintf 'COMMAND PID USER FD TYPE DEVICE SIZE/OFF NODE NAME\\nollama 1 owner 1u IPv4 0 0t0 TCP ${listener}\\n'\n`,
    { mode: 0o700 },
  );
  if (process.platform !== 'darwin') {
    writeFileSync(join(bin, 'stat'), '#!/bin/sh\nexec /usr/bin/stat -c %a "$3"\n', {
      mode: 0o700,
    });
  }
  const settings = join(folder, 'settings.json');
  const credentials = join(folder, 'credentials.json');
  writeFileSync(settings, '{}', { mode: 0o600 });
  writeFileSync(credentials, text, { mode: 0o600 });
  chmodSync(credentials, mode);
  const ran = spawnSync('sh', [CHECK, settings, credentials], {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${bin}:${process.env['PATH'] ?? '/usr/bin:/bin'}` },
    timeout: 10_000,
  });
  if (ran.error !== undefined) throw ran.error;
  return { code: ran.status, output: `${ran.stdout}${ran.stderr}` };
}

describe('the model agent install check', () => {
  it.each(['127.0.0.1:11434', '[::1]:11434'])('passes secret-free custody on %s', (listener) => {
    const result = check(JSON.stringify([OLLAMA]), 0o600, listener);
    expect(result.code).toBe(0);
    expect(result.output).toBe('model agent install check: passed\n');
  });

  it.each(['openrouter', 'hermes'])(
    'explains that %s keys need the provider guide',
    (destination) => {
      const keyed = {
        ref: destination,
        kind: 'api_key',
        account: `made-up-${destination}`,
        destination,
        header: 'authorization',
        scheme: 'bearer',
        value: MARKER,
      };
      const result = check(JSON.stringify([OLLAMA, keyed]));
      expect(result.code).toBe(1);
      expect(result.output).toContain('Ollama-only');
      expect(result.output).toContain('docs/local/model-agent.md');
      expect(result.output.includes(MARKER)).toBe(false);
      expect(result.output).not.toContain('passed');
    },
  );
});

describe('the model agent install check rejects unsafe credential files', () => {
  it.each([
    ['an empty list', []],
    ['a non-list', OLLAMA],
    ['a null entry', [null]],
    ['a missing reference', [{ ...OLLAMA, ref: undefined }]],
    ['a duplicate reference', [OLLAMA, OLLAMA]],
    ['an unknown scheme', [{ ...OLLAMA, scheme: 'unknown' }]],
    ['a value filed as none', [{ ...OLLAMA, value: MARKER }]],
    ['an empty value filed as none', [{ ...OLLAMA, value: '' }]],
    ['a null value filed as none', [{ ...OLLAMA, value: null }]],
    ['a header filed as none', [{ ...OLLAMA, header: 'authorization' }]],
  ])('refuses %s without printing file contents', (_label, entries) => {
    const result = check(JSON.stringify(entries));
    expect(result.code).toBe(1);
    expect(result.output.includes(MARKER)).toBe(false);
    expect(result.output).not.toContain('passed');
  });

  it('refuses malformed JSON without echoing its source', () => {
    const result = check(`[{"value":"${MARKER}", invalid}]`);
    expect(result.code).toBe(1);
    expect(result.output.includes(MARKER)).toBe(false);
    expect(result.output).toMatch(/^model agent install check:/u);
  });

  it('refuses a credential file readable by others', () => {
    expect(check(JSON.stringify([OLLAMA]), 0o644).code).toBe(1);
  });

  it('refuses Ollama listening beyond loopback', () => {
    expect(check(JSON.stringify([OLLAMA]), 0o600, '*:11434').code).toBe(1);
  });
});
