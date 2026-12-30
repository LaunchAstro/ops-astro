// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// A finished voice pack on the client's page (#4210): its portrait, and one file with every part.
// A pack still in review offers neither. Made up; no server.

import { afterEach, expect, it, vi } from 'vitest';
import { VoicePackScreen } from '../../apps/web/src/screens/voice-pack/VoicePack.tsx';
import { packFile } from '../../apps/web/src/screens/voice-pack/pack-file.ts';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import type { VoicePackGetResult } from '../../packages/core-wire/src/index.ts';
import { VOICE_PACK_PARTS } from '../../packages/core-records/src/voice/index.ts';
import { mount } from '../surfaces/mount.tsx';
import { HARBOUR_PACK } from '../visual/made-up-voice-pack.ts';
import { json, settle } from './mp-2-1-support.tsx';

afterEach(() => {
  vi.restoreAllMocks();
});

const PORTRAIT = '# Calm hands\n\nA made-up clinic.';
const FINISHED: VoicePackGetResult = { ...HARBOUR_PACK, standing: 'finished', portrait: PORTRAIT };

it('the file holds the portrait and every part under its title, and nothing of the writer’s', () => {
  const file = packFile(FINISHED);
  expect(file.startsWith('# Calm hands\n')).toBe(true);
  const titles = file.split('\n').filter((line) => line.startsWith('# '));
  expect(titles).toEqual(['# Calm hands', ...VOICE_PACK_PARTS.map(({ title }) => `# ${title}`)]);
  expect(file).toContain('| Formal or relaxed | 4 | lean **relaxed** |');
  expect(file).toContain('See Do and don’t say for');
  expect(file).not.toContain('status: draft');
  expect(packFile({ ...FINISHED, portrait: null }).startsWith('# Brand and voice guide\n')).toBe(
    true,
  );
});

const screenOf = async (answer: VoicePackGetResult) => {
  const client = new OperationsClient({
    origin: '',
    businessKey: 'alpha',
    signedIn: true,
    fetch: (input) =>
      Promise.resolve(
        json(String(input).endsWith('/voice_pack/get') ? answer : { ok: true, grants: [] }),
      ),
  });
  const page = await mount(
    <VoicePackScreen client={client} grantKey="alpha:c" clientId={answer.clientId} />,
  );
  await settle();
  return page;
};

it('a finished pack shows its portrait and saves one file; one in review offers neither', async () => {
  const saved: Blob[] = [];
  // jsdom has neither of the two.
  Object.assign(URL, {
    createObjectURL: (blob: Blob) => {
      saved.push(blob);
      return 'blob:made-up';
    },
    revokeObjectURL: () => {},
  });
  const names: string[] = [];
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function click(
    this: HTMLAnchorElement,
  ) {
    names.push(this.download);
  });
  const done = await screenOf(FINISHED);
  expect(done.find('[data-voice-portrait]')?.textContent).toContain('Calm hands');
  const button = done.all('button').find((one) => one.textContent === 'Download your voice pack');
  (button as HTMLButtonElement).click();
  expect(names).toEqual(['brand-voice.md']);
  expect(saved).toHaveLength(1);
  await done.unmount();

  const open = await screenOf(HARBOUR_PACK);
  expect(open.find('[data-voice-portrait]')).toBeNull();
  expect(open.text()).not.toContain('Download your voice pack');
  await open.unmount();
});
