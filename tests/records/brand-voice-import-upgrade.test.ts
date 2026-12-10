// SPDX-License-Identifier: AGPL-3.0-only
//
// A client copied from the voice app with answers that have no question here, then moved to a
// later release by `questionnaire.upgrade`: the upgrade makes a record of the later release and
// leaves the earlier one as it was, so the unmapped answers stay on the record the copy wrote
// them on, and `questionnaire.get` still answers them. The later release is v5's bank again
// under a made-up version, mapped from v5. Every name and answer is made up.

import { describe, expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import { outcome, useClientsWorld } from '../authority/c32-clients-world.ts';
import { freshClient } from './client-record-world.ts';
import { answersOf } from './brand-voice-world.ts';
import { importSpace, space } from './brand-voice-import-world.ts';
import { laterVoiceRelease } from './brand-voice-upgrade-releases.ts';
import { upgrade } from './brand-voice-upgrade-world.ts';

useClientsWorld();

const OK = { status: 200, code: 'ok' };

describe.skipIf(serverUrl === undefined)('a copied client moved to a later release', () => {
  it('the unmapped answers still read after the client moves to a later release', async () => {
    const client = await freshClient('Import Then Upgrade');
    const unmapped = [{ code: 'old_q', question: 'Q', answer: 'Kept past an upgrade' }];
    expect(
      outcome(await importSpace(space(client.id, 'Moved', { unmapped }), { apply: true })),
    ).toEqual(OK);
    const later = laterVoiceRelease();
    expect(outcome(await upgrade(client.id, later))).toEqual(OK);
    const read = await answersOf(client.id);
    expect(read['version']).toBe(later);
    expect(read['unmapped']).toEqual(unmapped);
  });
});
