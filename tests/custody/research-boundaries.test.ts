// SPDX-License-Identifier: AGPL-3.0-only
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it } from 'vitest';
import {
  DECLARATION_NAMES,
  registerOperation,
} from '../../packages/core-connectors/src/catalogue.ts';
import {
  RESEARCH_OPERATIONS,
  RESEARCH_PRICE,
} from '../../packages/core-connectors/src/research.ts';
import { eligibleRoutes } from '../../packages/core-connectors/src/data-class.ts';
import { parseCredentials, presented } from '../../packages/core-custody/src/credentials.ts';
import { parseDestinations } from '../../packages/core-custody/src/egress.ts';
import { parseExtras } from '../../packages/core-custody/src/egress-routes.ts';
import { researchDestination } from '../../packages/core-custody/src/research-destination.ts';
import { loadSiteEntry } from '../../scripts/m5/site-custody.ts';

it.each(DECLARATION_NAMES)('each Brave operation requires its %s declaration', (name) => {
  for (const operation of RESEARCH_OPERATIONS) {
    expect(registerOperation(operation).ok).toBe(true);
    const declaration = { ...operation.declaration };
    delete (declaration as Partial<typeof declaration>)[name];
    expect(registerOperation({ ...operation, declaration }).ok).toBe(false);
    expect(operation.declaration.quota_class.cost).toBe(RESEARCH_PRICE.microUsd);
  }
});
it('web text stays local even when owner work and a subscription are offered', () => {
  const field = [{ name: 'web', source: 'outside' as const, ownerWork: true }];
  expect(
    eligibleRoutes({ web: 'web_text' }, field, [
      { key: 'plan', reach: 'cloud', credentialKind: 'subscription' },
    ]),
  ).toMatchObject({ ok: false, code: 'LOCAL_MODEL_REQUIRED' });
  expect(
    eligibleRoutes({ web: 'web_text' }, field, [{ key: 'local', reach: 'local' }]),
  ).toMatchObject({ ok: true });
});
it('Brave custody admits only its host, both fixed schemas and its own credential header', () => {
  const destination = researchDestination();
  expect(parseDestinations([destination]).ok).toBe(true);
  expect(parseDestinations([{ ...destination, origin: 'https://example.com' }]).ok).toBe(false);
  expect(parseDestinations([{ ...destination, post: undefined }]).ok).toBe(false);
  expect(
    parseDestinations([{ ...destination, routes: [{ method: 'GET', path: '/anything' }] }]).ok,
  ).toBe(false);
  expect(parseExtras({ headers: { 'x-subscription-token': 'injected-value' } })).toBeUndefined();
});
it('the owner-only loader takes the Brave entry by reference and custody presents the raw key', () => {
  const folder = mkdtempSync(join(tmpdir(), 'brave-load-'));
  const file = join(folder, 'credentials.json');
  const value = `canary-${randomBytes(20).toString('hex')}`;
  try {
    expect(loadSiteEntry(file, 'brave', value)).toBe('loaded');
    expect(loadSiteEntry(file, 'brave', value)).toBe('already loaded');
    const parsed = parseCredentials(JSON.parse(readFileSync(file, 'utf8')));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) throw new Error('credential not loaded');
    const credential = parsed.credentials.get('brave')!;
    expect(credential.header).toBe('x-subscription-token');
    expect(presented(credential) === value).toBe(true);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
