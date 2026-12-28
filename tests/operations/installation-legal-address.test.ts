// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite conformance isolation: the installation's own legal documents at a business-free address (#2717): served from the operating business only, with no fallback to another business's words
//
// #1999 PR 1 (#2717), proof 16: the installation's own legal documents at a
// business-free address, `/api/public/legal/<document>`, read signed out from
// the operating business only (`ops.installation.operator_business_id`). No
// pointer, nothing published, a draft, the breach runbook and a partial pin
// are one NOT_FOUND with no fallback to any other business; each business's
// pinned links keep returning its own bytes. Red on main: no such route.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import {
  CANARY,
  closeLegal,
  digestOf,
  draft,
  draftBody,
  harness,
  openLegal,
  readPublic,
  released,
} from './c81-legal-documents-world.ts';

beforeAll(async () => {
  if (serverUrl === undefined) return;
  await openLegal('instlegal');
}, 120_000);
afterAll(async () => {
  await closeLegal();
});

const readInstallation = async (
  document: string,
  query = '',
): Promise<{ readonly status: number; readonly text: string }> => {
  const response = await harness.world.api.request(`/api/public/legal/${document}${query}`);
  return { status: response.status, text: await response.text() };
};

const NOT_FOUND = { status: 404, text: JSON.stringify({ code: 'NOT_FOUND' }) };

describe.skipIf(serverUrl === undefined)('the installation privacy policy', () => {
  it('16. nothing published, a draft, the breach runbook, a partial pin and no pointer are one NOT_FOUND with no fallback', async () => {
    const { world } = harness;
    // Bravo publishes; alpha operates and has only a draft.
    const bravo = await released(
      { document: 'privacy-policy', body: `bravo policy ${randomUUID()}` },
      world.bea.token,
      'bravo',
    );
    expect((await draft(draftBody({ body: `draft ${CANARY}` }))).code).toBe('ok');
    const unpublished = await readInstallation('privacy-policy');
    expect(unpublished).toEqual(NOT_FOUND);
    expect(unpublished.text).not.toContain(bravo.body.body);

    const ours = await released({
      document: 'privacy-policy',
      body: `alpha policy ${randomUUID()}`,
    });
    expect(await readInstallation('breach-runbook')).toEqual(NOT_FOUND);
    expect(await readInstallation('not-a-document')).toEqual(NOT_FOUND);
    expect(await readInstallation('privacy-policy', `?version=${ours.body.version}`)).toEqual(
      NOT_FOUND,
    );

    // No pointer: nothing, not the first business found.
    await world.db.admin.execute('update ops.installation set operator_business_id = null');
    try {
      expect(await readInstallation('privacy-policy')).toEqual(NOT_FOUND);
    } finally {
      await world.db.admin.execute('update ops.installation set operator_business_id = $1', [
        world.alpha,
      ]);
    }
  });
});

describe.skipIf(serverUrl === undefined)('the installation privacy policy', () => {
  it('16. the policy is served signed out from the operating business only, and each business’s pinned link returns its own bytes', async () => {
    const { world } = harness;
    const alpha = await released({ document: 'data-handling', body: `alpha data ${randomUUID()}` });
    const bravo = await released(
      { document: 'data-handling', body: `bravo data ${randomUUID()}` },
      world.bea.token,
      'bravo',
    );
    const shown = await readInstallation('data-handling');
    expect(shown.status).toBe(200);
    expect(JSON.parse(shown.text)).toMatchObject({ body: alpha.body.body });
    expect(shown.text).not.toContain(bravo.body.body);

    const pinned = `?version=${alpha.body.version}&digest=${digestOf(String(alpha.body.body))}`;
    expect(JSON.parse((await readInstallation('data-handling', pinned)).text)).toMatchObject({
      body: alpha.body.body,
    });
    expect(JSON.parse((await readPublic('alpha', 'data-handling')).text)).toMatchObject({
      body: alpha.body.body,
    });
    expect(JSON.parse((await readPublic('bravo', 'data-handling')).text)).toMatchObject({
      body: bravo.body.body,
    });
  });
});
