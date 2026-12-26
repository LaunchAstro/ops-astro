// SPDX-License-Identifier: AGPL-3.0-only
//
// What the media gate starts with (#4003): its six settings, each read once
// by its name, and nothing else of an environment that also holds the hosted
// provider's keys. One missing or out of its form stops the start, and so do
// two equal caller secrets, which would give the scanner the API's rights.
// The refusal names the setting and never a value. The processes that may not
// hold the store's key, or the scanner's secret, refuse to start beside one.

import { expect, it } from 'vitest';
import { HELD_ELSEWHERE } from '../../apps/api/held-elsewhere.ts';
import { createFunctionHandler } from '../../apps/api/function.ts';
import { gateSettings, GATE_SETTINGS } from '../../apps/media-gate/settings.ts';
import { callerSecret } from './media-gate-world.ts';

const GOOD: Readonly<Record<string, string>> = {
  MEDIA_R2_KEY_ID: '0123456789abcdef0123456789abcdef',
  MEDIA_R2_SECRET: 'a-planted-store-secret-0123456789abcdef',
  MEDIA_R2_ORIGIN: 'https://0123456789abcdef.r2.cloudflarestorage.com',
  MEDIA_R2_BUCKET: 'a-made-up-bucket',
  MEDIA_GATE_API_SECRET: callerSecret(),
  MEDIA_GATE_SCANNER_SECRET: callerSecret(),
};

/** What a start with these settings refuses with, and that no value is in it. */
function refusal(over: Readonly<Record<string, string | undefined>>): string {
  const settings: Record<string, string | undefined> = { ...GOOD, ...over };
  let said = '';
  try {
    gateSettings((name) => settings[name]);
  } catch (error) {
    said = String(error);
  }
  for (const value of Object.values(settings))
    if (value !== undefined && value !== '') expect(said.includes(value)).toBe(false);
  return said;
}

it('it starts with its six settings, each asked for once by name, and asks for no other', () => {
  const asked: string[] = [];
  const settings = gateSettings((name) => {
    asked.push(name);
    return GOOD[name];
  });
  expect(asked).toEqual([
    'MEDIA_R2_KEY_ID',
    'MEDIA_R2_SECRET',
    'MEDIA_R2_ORIGIN',
    'MEDIA_R2_BUCKET',
    'MEDIA_GATE_API_SECRET',
    'MEDIA_GATE_SCANNER_SECRET',
  ]);
  expect(settings).toMatchObject({
    origin: GOOD['MEDIA_R2_ORIGIN'],
    apiSecret: GOOD['MEDIA_GATE_API_SECRET'],
    scannerSecret: GOOD['MEDIA_GATE_SCANNER_SECRET'],
    credential: {
      scheme: 'sigv4',
      store: { bucket: 'a-made-up-bucket', region: 'auto', keyId: GOOD['MEDIA_R2_KEY_ID'] },
    },
  });
});

it.each(GATE_SETTINGS)('without %s it does not start, and says which is missing', (name) => {
  expect(refusal({ [name]: undefined })).toContain(`${name} is not set`);
  expect(refusal({ [name]: '' })).toContain(`${name} is not set`);
});

it('two equal caller secrets stop the start', () => {
  expect(refusal({})).toBe('');
  expect(refusal({ MEDIA_GATE_SCANNER_SECRET: GOOD['MEDIA_GATE_API_SECRET'] })).toContain(
    'must differ',
  );
});

it.each(['MEDIA_GATE_API_SECRET', 'MEDIA_GATE_SCANNER_SECRET'])(
  'a %s that is short or not random text stops the start',
  (name) => {
    for (const value of ['short', 'x'.repeat(42), `${'x'.repeat(42)} `, 'x'.repeat(129)])
      expect(refusal({ [name]: value })).toContain(`${name} is not a random caller secret`);
  },
);

it.each([
  'http://store.example.test',
  'http://127.0.0.1:9000',
  'https://127.0.0.1',
  'https://169.254.169.254',
  'https://[::1]',
  'https://2130706433',
  'https://localhost',
  'https://*.r2.cloudflarestorage.com',
  'https://name:pass@example.test',
  'https://store.example.test/',
  'https://store.example.test/a-bucket',
  'https://store.example.test?x=1',
  'https://STORE.example.test',
  'https://store.example.test https://other.example.test',
  'store.example.test',
  'file:///etc/passwd',
])('a store that is not one bare HTTPS origin by name stops the start: %s', (origin) => {
  expect(refusal({ MEDIA_R2_ORIGIN: origin })).toContain('MEDIA_R2_ORIGIN must be one bare HTTPS');
});

it.each([
  ['MEDIA_R2_BUCKET', 'a/b'],
  ['MEDIA_R2_BUCKET', '../other'],
  ['MEDIA_R2_BUCKET', 'UPPER'],
  ['MEDIA_R2_KEY_ID', 'a key id with spaces'],
  ['MEDIA_R2_SECRET', 'too-short'],
  ['MEDIA_R2_SECRET', 'a secret with spaces in it 0123456789'],
])('a %s out of its form stops the start', (name, value) => {
  expect(refusal({ [name]: value })).toContain('is not well formed');
});

it.each(['MEDIA_R2_KEY_ID', 'MEDIA_R2_SECRET', 'MEDIA_GATE_SCANNER_SECRET'])(
  'the hosted API does not start beside %s',
  (name) => {
    expect(HELD_ELSEWHERE).toContain(name);
    const planted = GOOD[name] ?? '';
    let said = '';
    try {
      createFunctionHandler({ [name]: planted });
    } catch (error) {
      said = String(error);
    }
    expect(said).toContain(`${name} set`);
    expect(said.includes(planted)).toBe(false);
  },
);
