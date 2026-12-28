// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: A client copied from the voice app with unmapped answers, then moved to a later release: questionnaire.get still answers the unmapped answers, which stay on the earlier record the copy wrote them on; a copy sent again is told the client was copied earlier; the client holds one live brand voice link per release, so no one-link-per-client index can be built.
//
// A client copied from the voice app with answers that have no question here, then moved to a
// later release by `questionnaire.upgrade`: the upgrade makes a record of the later release and
// leaves the earlier one as it was, so the unmapped answers stay on the record the copy wrote
// them on, and `questionnaire.get` still answers them. A copy sent again after the move is still
// told the client was copied by an earlier run. The client then holds two live brand voice links,
// one per release, which is why no index holds one link per client. The later release is v5's
// bank again under a made-up version, mapped from v5. Every name and answer is made up.

import { describe, expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import { harness, outcome, useClientsWorld } from '../authority/c32-clients-world.ts';
import { freshClient } from './client-record-world.ts';
import { answersOf, voiceCounts } from './brand-voice-world.ts';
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

  it('a copy sent again after the client moved to a later release is still told the client was copied by an earlier run', async () => {
    const client = await freshClient('Import Then Upgrade Again');
    const copied = space(client.id, 'Moved Again');
    expect(outcome(await importSpace(copied, { apply: true }))).toEqual(OK);
    expect(outcome(await upgrade(client.id, laterVoiceRelease()))).toEqual(OK);
    expect(outcome(await importSpace(copied, { apply: true }))).toEqual({
      status: 409,
      code: 'VOICE_ALREADY_COPIED',
    });
  });

  it('a client moved to a later release holds two live brand voice links, one per release, so an index of one live link per client cannot be built', async () => {
    const client = await freshClient('Import Two Releases');
    expect(outcome(await importSpace(space(client.id, 'Two'), { apply: true }))).toEqual(OK);
    expect(outcome(await upgrade(client.id, laterVoiceRelease()))).toEqual(OK);
    expect(await voiceCounts(client.id)).toEqual({ records: 2, links: 2 });
    const index = 'brand_voice_one_link_per_client_probe';
    try {
      await expect(
        harness.world.db.admin.execute(
          `create unique index ${index} on public.record_links (business_id, from_record_id)
            where link_type = 'brand_voice' and ended_at is null`,
        ),
      ).rejects.toMatchObject({ code: '23505' });
    } finally {
      await harness.world.db.admin.execute(`drop index if exists public.${index}`);
    }
  });
});
