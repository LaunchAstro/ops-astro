// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
//
// The client record's brand voice section draws the release the client is on, as
// `questionnaire.get` names it: a client moved to a later release shows its answers under that
// release's questions and sections, with its options in words. An answer on a release this build
// does not hold still shows, by its question code. Every name and answer is made up.

import { afterEach, describe, expect, it } from 'vitest';
import { BrandVoiceSection } from '../../apps/web/src/screens/clients/brand-voice-section.tsx';
import type { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { AI_PERMISSION_READS } from '../visual/made-up-ai-permission.ts';
import { questionnaireView } from '../../packages/core-commands/src/reads/questionnaire-read.ts';
import {
  NAME,
  REACH_SECOND,
  SECOND_VERSION,
  releaseFirst,
  releaseSecond,
  said,
} from '../records/brand-voice-upgrade-releases.ts';
import { mount, settle, type Mounted } from '../surfaces/mount.tsx';

const CLIENT_ID = '7a3c1f0e-0000-4000-8000-000000000001';

const live: Mounted[] = [];
afterEach(async () => {
  await Promise.all(live.splice(0).map(async (page) => await page.unmount()));
});

/** The section, mounted on a reader that answers `questionnaire.get` for a client on `version`, and its AI permission. */
async function drawn(version: string, answers: Record<string, unknown>): Promise<Mounted> {
  const answer = questionnaireView({
    clientId: CLIENT_ID,
    archived: false,
    version,
    recordId: 'b5d1c2a0-0000-4000-8000-0000000000aa',
    revision: 1,
    answers: answers as never,
    earlier: [],
    unmapped: [],
  });
  const permission = AI_PERMISSION_READS['client.ai_permission'];
  const values: Record<string, unknown> = {
    'questionnaire.get': answer,
    'client.ai_permission': permission,
  };
  const client = {
    read: (name: string) =>
      Promise.resolve(
        name in values
          ? { ok: true, value: values[name] }
          : { unavailable: true, because: 'This fixture only serves the questionnaire.' },
      ),
  };
  const page = await mount(
    <BrandVoiceSection
      client={client as unknown as OperationsClient}
      clientId={CLIENT_ID}
      grantKey="alpha:ada"
    />,
  );
  live.push(page);
  await settle();
  await settle();
  return page;
}

describe("a client's brand voice on a later release", () => {
  it('shows each answer under the release the client is on, its option in words', async () => {
    releaseFirst();
    releaseSecond();
    const page = await drawn(SECOND_VERSION, {
      [NAME]: said('Made-up Joinery DISPLAY-CANARY'),
      [REACH_SECOND]: said('opt_madeup_b2'),
    });
    const text = page.find('[data-brand-voice]')?.textContent ?? '';
    expect(text).toContain('Made-up Joinery DISPLAY-CANARY');
    expect(text).toContain('How do people reach you first?');
    expect(text).toContain('Email');
  });

  it('shows an answer on a release this build does not hold, by its question code', async () => {
    const page = await drawn('madeup-2026-12-31-v9', { q_madeup_later: said('LATER-CANARY') });
    const text = page.find('[data-brand-voice]')?.textContent ?? '';
    expect(text).toContain('LATER-CANARY');
  });
});
