// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
//
// Beside the brand voice submit, one line says how many of the client's files are still being
// checked (#4004). It never holds the submit up: not while files wait, not when the list cannot be
// read. The server here is made up.
import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { BrandVoiceScreen } from '../../apps/web/src/screens/brand-voice/BrandVoice.tsx';
import { SessionStore } from '../../apps/web/src/session/token.ts';
import { VOICE_V5 } from '../../packages/core-records/src/voice/index.ts';
import { hostedStandIn, realtimeOn } from '../support/hosted-stand-in.ts';
import { mount, type Mounted } from '../surfaces/mount.tsx';
import { json } from './mp-2-1-support.tsx';

const CLIENT = '7a3c1f0e-0000-4000-8000-000000000001';
const FILE = {
  clientId: CLIENT,
  originalName: 'made-up-example.pdf',
  type: 'application/pdf',
  byteCount: 12,
  digest: `sha256:${'a'.repeat(64)}`,
  uploadedBy: 'made-up-person',
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-01T00:00:00Z',
  kind: 'writing',
  direction: 'keep',
  currentFit: 'current',
  likes: '',
  dislikes: '',
  desiredChanges: '',
};
const SUBMIT = '[data-voice-submit] button';
const LINE = '[data-voice-files]';

let realtime: ReturnType<typeof realtimeOn>;
let page: Mounted | undefined;
beforeEach(() => {
  realtime = realtimeOn();
  new SessionStore(sessionStorage).set({
    portal: null,
    businessKey: 'alpha',
    email: 'client@example.test',
  });
});
afterEach(async () => {
  await page?.unmount();
  page = undefined;
  realtime.stop();
  sessionStorage.clear();
});
const wait = async (ms: number): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

const questionnaire = {
  clientId: CLIENT,
  version: VOICE_V5.version,
  archived: false,
  recordId: null,
  answers: Object.fromEntries(
    VOICE_V5.questions.map(({ code }) => [code, { main: '', followup: '', note: 'Said' }]),
  ),
  shows: VOICE_V5.questions.map((each) => each.code),
  followups: [],
  submissions: [],
  progress: {},
};

/** A client's questionnaire, ready to submit, with files in these states; null cannot be read. */
async function visit(states: readonly string[] | null, action: 'write' | 'read' = 'write') {
  const on = { states };
  const submitted: unknown[] = [];
  const lists: unknown[] = [];
  const hosted = hostedStandIn(async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith('/session/capabilities'))
      return json({ ok: true, grants: [{ collection: 'questionnaire', action }] });
    if (path.endsWith('/questionnaire/get')) return json({ ok: true, questionnaire });
    if (path.endsWith('/questionnaire/submit')) {
      submitted.push(init?.body);
      return json({ ok: true, recordId: null, revision: null });
    }
    if (path.endsWith('/reference/list')) {
      lists.push(init?.body);
      if (on.states === null) return new Response('{}', { status: 503 });
      const references = on.states.map((status, at) => ({
        ...FILE,
        referenceId: `file-${String(at)}`,
        status,
      }));
      return json({ ok: true, clientId: CLIENT, uploads: 'open', references });
    }
    return await Promise.resolve(new Response('{}', { status: 404 }));
  }, realtime.fake);
  const client = new OperationsClient({
    origin: 'http://api.test',
    businessKey: 'alpha',
    signedIn: true,
    fetch: hosted.fetch,
  });
  page = await mount(
    <BrandVoiceScreen
      client={client}
      grantKey="alpha:client"
      clientId={CLIENT}
      storage={sessionStorage}
    />,
  );
  await wait(20);
  return { page, on, submitted, lists };
}

it.each([
  [['waiting', 'ready', 'waiting'], "2 files are still being checked; they'll follow."],
  [['waiting', 'refused', 'pending'], "1 file is still being checked; it'll follow."],
])('with files %j says: %s, and submits all the same', async (states, words) => {
  const visited = await visit(states);
  expect(visited.page.find(LINE)?.textContent).toBe(words);
  expect(visited.page.find(SUBMIT)).toHaveProperty('disabled', false);
  await visited.page.click(SUBMIT);
  await wait(20);
  expect(visited.submitted).toHaveLength(1);
  expect(visited.page.text()).not.toContain('Not submitted.');
});

it.each([
  ['nothing waits', ['ready', 'refused', 'pending']],
  ['there is no file', []],
  ['the list cannot be read', null],
])('says nothing and submits when %s', async (_, states) => {
  const visited = await visit(states);
  expect(visited.page.find(LINE)).toBeNull();
  await visited.page.click(SUBMIT);
  await wait(20);
  expect(visited.submitted).toHaveLength(1);
});

it('takes the line away once the check is over, without a visit', async () => {
  const visited = await visit(['waiting']);
  expect(visited.page.find(LINE)).not.toBeNull();
  visited.on.states = ['ready'];
  await wait(10_000);
  expect(visited.page.find(LINE)).toBeNull();
  expect(visited.page.find(SUBMIT)).toHaveProperty('disabled', false);
});

it('asks for no files on a preview, which cannot submit', async () => {
  const visited = await visit(['waiting'], 'read');
  expect(visited.page.find('[data-voice-mode="preview"]')).not.toBeNull();
  expect(visited.lists).toEqual([]);
  expect(visited.page.find(LINE)).toBeNull();
});
