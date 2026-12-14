// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
//
// No SSE route carries `questionnaire:<id>`: the remote change reaches the portal
// through the hosted Realtime mint and a broadcast (`hosted-stand-in.ts`).
import { expect, it } from 'vitest';
import { BrandVoiceScreen } from '../../apps/web/src/screens/brand-voice/BrandVoice.tsx';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { VOICE_V5 } from '../../packages/core-records/src/voice/index.ts';
import { mount, settle } from '../surfaces/mount.tsx';
import { json } from './mp-2-1-support.tsx';
import type { FakeRealtime } from '../support/fake-realtime.ts';
import { hostedStandIn, realtimeOn } from '../support/hosted-stand-in.ts';

const CLIENT = '7a3c1f0e-0000-4000-8000-000000000001';
const LINE = 'q_9b3091711feb';

function questionnaire(elsewhere: string) {
  return {
    ok: true,
    questionnaire: {
      clientId: CLIENT,
      version: VOICE_V5.version,
      archived: false,
      recordId: null,
      answers: { [LINE]: { main: elsewhere, followup: '', note: '' } },
      shows: VOICE_V5.questions.map((q) => q.code),
      followups: [],
      submissions: [],
      progress: {
        sections: [],
        answered: 1,
        total: VOICE_V5.questions.length,
        required: 117,
        remaining: 116,
        ready: false,
      },
    },
  };
}

/** The portal's server; its live routes answer as a hosted deployment's (`hosted-stand-in.ts`). */
function server(realtime: FakeRealtime) {
  let reads = 0;
  let elsewhere = 'First remote answer';
  const hosted = hostedStandIn(async (url) => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith('/session/capabilities'))
      return json({ ok: true, grants: [{ collection: 'questionnaire', action: 'write' }] });
    if (!path.endsWith('/questionnaire/get')) return new Response('{}', { status: 404 });
    reads += 1;
    return await Promise.resolve(json(questionnaire(elsewhere)));
  }, realtime);
  const client = new OperationsClient({
    origin: 'http://api.test',
    businessKey: 'alpha',
    signedIn: true,
    fetch: hosted.fetch,
  });
  return {
    client,
    reads: () => reads,
    joined: hosted.joined,
    invalidate: async () => {
      elsewhere = 'Changed by another permitted viewer';
      await hosted.changed(`questionnaire:${CLIENT}`);
    },
  };
}

it('a questionnaire change re-reads the open portal while preserving its local answer and input', async () => {
  const realtime = realtimeOn();
  const api = server(realtime.fake);
  const page = await mount(
    <BrandVoiceScreen
      client={api.client}
      grantKey="alpha:client"
      clientId={CLIENT}
      storage={null}
    />,
  );
  try {
    await settle();
    await api.joined();
    await page.click('[data-voice-section="Your story and your shoot"] [data-voice-open] button');
    await settle();
    const selector = `[data-question="${LINE}"] input`;
    const input = page.host.querySelector(selector);
    expect(input).not.toBeNull();
    await page.type(selector, 'Local unsent words');
    const before = api.reads();
    await api.invalidate();
    expect(api.reads()).toBe(before + 1);
    expect(page.host.querySelector(selector)).toBe(input);
    expect((input as HTMLInputElement).value).toBe('Local unsent words');
  } finally {
    await page.unmount();
    realtime.stop();
  }
});
