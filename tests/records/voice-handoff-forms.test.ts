// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: The real operator read selects each form's own submitted answers and version. A typed empty References stand-in isolates the form-selection behaviour from the unfinished signed reader.
import { describe, expect, it, vi } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import { as, outcome, useClientsWorld } from '../authority/c32-clients-world.ts';
import { freshClient } from './client-record-world.ts';
import { clientPerson } from './brand-voice-world.ts';
import { READY_AT, fill, submit } from './brand-voice-submit-world.ts';
import { meetRequired, webSubmit, WEBSITE, WEBSITE_VERSION } from './website-onboarding-world.ts';

vi.mock('../../packages/core-commands/src/reads/handoff-references.ts', () => ({
  readHandoffReferences: () => Promise.resolve([]),
}));

useClientsWorld();
const OK = { status: 200, code: 'ok' };

describe.skipIf(serverUrl === undefined)('handoff form separation', () => {
  it('a brand voice submission never supplies the website handoff', async () => {
    const client = await freshClient('Handoff Two Forms');
    const person = await clientPerson(client.id);
    await fill(client.id, READY_AT, person.actorId, 'CANARY-brand-only');
    expect(outcome(await submit(client.id, { token: person.token }))).toEqual(OK);
    const before = await as('/questionnaire/handoff', { clientId: client.id, form: WEBSITE });
    expect(outcome(before)).toEqual({ status: 409, code: 'VOICE_NOT_SUBMITTED' });
    expect(before.text).not.toContain('CANARY-brand-only');
    const answers = await meetRequired(client.id, { token: person.token });
    expect(outcome(await webSubmit(client.id, { token: person.token }))).toEqual(OK);
    const website = await as('/questionnaire/handoff', { clientId: client.id, form: WEBSITE });
    expect(outcome(website)).toEqual(OK);
    expect(website.body['handoff']).toMatchObject({
      form: WEBSITE,
      submission: { version: WEBSITE_VERSION, answers },
    });
    expect(website.text).not.toContain('CANARY-brand-only');
    const brand = await as('/questionnaire/handoff', { clientId: client.id });
    expect(outcome(brand)).toEqual(OK);
    expect(brand.text).toContain('CANARY-brand-only');
  });
});
