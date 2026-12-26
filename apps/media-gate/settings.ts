// SPDX-License-Identifier: AGPL-3.0-only
//
// The media gate's settings (#4003): six names, each read once at the start
// and checked, and no other name of the function's environment. The hosted
// provider puts keys of its own beside them, which reach every business; the
// gate never asks for one. A problem names the setting and never its value,
// and stops the start.
//
// The store is one bare HTTPS origin, a name and never an address, so the
// certificate proves the other end of every connection. The two callers'
// secrets must differ: were they equal, the scanner would hold the API's
// rights.

import {
  parseCredentials,
  type StoredCredential,
} from '../../packages/core-custody/src/media-gate.ts';

export const GATE_SETTINGS = [
  'MEDIA_R2_KEY_ID',
  'MEDIA_R2_SECRET',
  'MEDIA_R2_ORIGIN',
  'MEDIA_R2_BUCKET',
  'MEDIA_GATE_API_SECRET',
  'MEDIA_GATE_SCANNER_SECRET',
] as const;
type Name = (typeof GATE_SETTINGS)[number];

/** The one entry the gate holds, by the name the app's adapter calls it. */
export const STORE_REF = 'media';

export interface GateSettings {
  readonly apiSecret: string;
  readonly scannerSecret: string;
  readonly origin: string;
  readonly credential: StoredCredential;
}

/** A host name: two labels or more, the last not a number, so no address and no wildcard. */
function isHostName(host: string): boolean {
  const labels = host.split('.');
  return (
    labels.length >= 2 &&
    labels.every((label) => /^[a-z0-9-]{1,63}$/u.test(label)) &&
    /^[a-z]/u.test(labels.at(-1) ?? '')
  );
}

function storeOrigin(raw: string): string {
  const problem = new Error('MEDIA_R2_ORIGIN must be one bare HTTPS origin, by name.');
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw problem;
  }
  if (url.protocol !== 'https:' || url.origin !== raw || !isHostName(url.hostname)) throw problem;
  return url.origin;
}

function callerSecret(name: Name, value: string): string {
  if (!/^[\w-]{43,128}$/u.test(value)) throw new Error(`${name} is not a random caller secret.`);
  return value;
}

export function gateSettings(read: (name: Name) => string | undefined): GateSettings {
  const [keyId, value, origin, bucket, api, scanner] = GATE_SETTINGS.map((name) => {
    const given = read(name);
    if (given === undefined || given === '') throw new Error(`${name} is not set.`);
    return given;
  }) as [string, string, string, string, string, string];
  const apiSecret = callerSecret('MEDIA_GATE_API_SECRET', api);
  const scannerSecret = callerSecret('MEDIA_GATE_SCANNER_SECRET', scanner);
  if (apiSecret === scannerSecret)
    throw new Error('MEDIA_GATE_API_SECRET and MEDIA_GATE_SCANNER_SECRET must differ.');
  const entry = {
    ref: STORE_REF,
    kind: 'cloud_credential',
    scheme: 'sigv4',
    account: STORE_REF,
    destination: STORE_REF,
    bucket,
    region: 'auto',
    keyId,
    value,
  };
  const parsed = parseCredentials([entry]);
  const credential = parsed.ok ? parsed.credentials.get(STORE_REF) : undefined;
  if (credential === undefined)
    throw new Error('MEDIA_R2_KEY_ID, MEDIA_R2_SECRET or MEDIA_R2_BUCKET is not well formed.');
  return { apiSecret, scannerSecret, origin: storeOrigin(origin), credential };
}
