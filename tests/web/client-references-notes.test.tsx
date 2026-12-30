// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { act } from 'react';
import { describe, expect, it, vi } from 'vitest';
import {
  delay,
  list,
  missingPart,
  offline,
  pdf,
  pendingFile,
  press,
  reference,
  refusal,
  selectFile,
  world,
} from './client-references-screen-world.ts';
import { FLOOR_MS, hubOf } from '../../apps/web/src/data/live.ts';
import type { ReferenceSummary } from '../../apps/web/src/screens/brand-voice/references/api.ts';
import {
  ReferenceNotesFields,
  type ReferenceNotes,
} from '../../apps/web/src/screens/brand-voice/references/notes.tsx';
import { ReferencesScreen } from '../../apps/web/src/screens/brand-voice/references/Screen.tsx';
import { BrandVoiceSection } from '../../apps/web/src/screens/clients/brand-voice-section.tsx';
import { mount, settle } from '../surfaces/mount.tsx';

const notes: ReferenceNotes = {
  kind: 'writing',
  direction: 'keep',
  currentFit: 'current',
  likes: 'Plain language',
  dislikes: 'Long sentences',
  desiredChanges: 'Shorten the introduction',
};

describe('Reference notes', () => {
  it('draws three shared dropdowns and three labelled boxes', async () => {
    const edits: unknown[] = [];
    const page = await mount(
      <ReferenceNotesFields
        notes={notes}
        disabled={false}
        onChange={(field, value) => edits.push([field, value])}
      />,
    );
    expect(page.all('.sel__btn')).toHaveLength(3);
    expect(page.all('textarea')).toHaveLength(3);
    expect(page.text()).toContain('Current fit');
    await page.type('textarea', 'Warm language');
    expect(edits).toEqual([['likes', 'Warm language']]);
  });

  it('disables every note in a teammate preview', async () => {
    const page = await mount(
      <ReferenceNotesFields
        notes={notes}
        disabled
        onChange={() => {
          throw new Error('preview wrote');
        }}
      />,
    );
    expect(page.all('button:disabled')).toHaveLength(3);
    expect(page.all('textarea:disabled')).toHaveLength(3);
    expect(page.text()).toContain('Shorten the introduction');
  });
});

it('a file the client adds reaches the open record on the fallback, and a failed read keeps nothing', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  const { api, props } = world(false);
  const page = await mount(
    <BrandVoiceSection client={props.client} clientId={props.clientId} grantKey={props.grantKey} />,
  );
  try {
    await settle();
    await settle();
    const added = { ...reference, referenceId: 'added', originalName: 'added-later.pdf' };
    vi.mocked(api.list).mockResolvedValue(list(reference, added));
    await act(() => vi.advanceTimersByTimeAsync(FLOOR_MS));
    await settle();
    expect(page.find('[data-record-references]')?.textContent).toContain('added-later.pdf');
    vi.mocked(api.list).mockResolvedValue(offline);
    await act(() => vi.advanceTimersByTimeAsync(FLOOR_MS));
    await settle();
    expect(page.find('[data-record-references]')?.textContent).toContain('could not be read');
    expect(page.text()).not.toContain('added-later.pdf');
    expect(api.annotate).not.toHaveBeenCalled();
  } finally {
    await page.unmount();
    vi.useRealTimers();
  }
});

const wait = async (ms: number): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};
const NOTE = `[data-reference="${reference.referenceId}"] textarea`;
const added = { ...reference, referenceId: 'added', originalName: 'added-later.pdf' };

/** The client's own page over these files; `changed` is the signal of the client's topic (#4198). */
async function ownPage(...files: ReferenceSummary[]) {
  vi.useFakeTimers();
  const { api, props } = world(true);
  vi.mocked(api.list).mockResolvedValue(list(...files));
  const followed = new Map<string, () => void>();
  vi.spyOn(hubOf(props.client), 'follow').mockImplementation((topic, onChange) => {
    followed.set(topic, () => onChange('changed'));
    return () => {
      followed.delete(topic);
    };
  });
  const page = await mount(<ReferencesScreen {...props} />);
  await wait(0);
  const changed = async (): Promise<void> => {
    followed.get(`questionnaire:${props.clientId}`)?.();
    await wait(0);
  };
  const sent = (): readonly unknown[] => [
    ...vi.mocked(api.start).mock.calls,
    ...vi.mocked(api.complete).mock.calls,
    ...vi.mocked(api.annotate).mock.calls,
    ...vi.mocked(api.remove).mock.calls,
  ];
  /** The clients whose files this page listens for. */
  const follows = () => [...followed.keys()].filter((topic) => topic.startsWith('questionnaire:'));
  return { api, page, props, changed, sent, follows };
}

it('a file finished or removed in another tab shows at once, and on the fallback without a signal', async () => {
  const { api, page, changed, sent } = await ownPage(pendingFile('finished'), pendingFile('gone'));
  vi.mocked(api.list).mockResolvedValue(list({ ...pendingFile('finished'), status: 'ready' }));
  await changed();
  expect(page.all('[data-reference]')).toHaveLength(1);
  expect(page.find('[data-reference="finished"]')?.textContent).toContain('Ready');
  vi.mocked(api.list).mockResolvedValue(list(added));
  await wait(FLOOR_MS);
  expect(page.all('[data-reference]')).toHaveLength(1);
  expect(page.text()).toContain('added-later.pdf');
  expect(sent()).toEqual([]);
});

it('a note being typed keeps its words, its box and the caret through a change and through failed reads', async () => {
  const { api, page, changed, sent } = await ownPage(reference);
  const box = page.all(NOTE)[0] as HTMLTextAreaElement;
  await act(() => {
    box.focus();
  });
  await page.type(NOTE, 'Half a sen');
  vi.mocked(api.list).mockResolvedValue(list(added, { ...reference, likes: 'From another tab' }));
  await changed();
  expect(page.text()).toContain('added-later.pdf');
  vi.mocked(api.list)
    .mockResolvedValueOnce(offline)
    .mockResolvedValueOnce({ ...refusal, code: 'QUOTA_EXCEEDED' })
    .mockRejectedValueOnce(new TypeError('Failed to fetch'));
  await changed();
  await changed();
  await changed();
  expect(api.list).toHaveBeenCalledTimes(5);
  expect(page.text()).toContain('added-later.pdf');
  expect(page.all(NOTE)[0]).toBe(box);
  expect(document.activeElement).toBe(box);
  expect(box.value).toBe('Half a sen');
  expect(sent()).toEqual([]);
  // Its own wait still sends it, once.
  await wait(650);
  expect(sent()).toEqual([[reference.referenceId, 'likes', 'Half a sen', expect.any(String)]]);
});

it('an answer that a saved note has overtaken is dropped, and the list is asked for once more', async () => {
  const { api, page, changed } = await ownPage(reference);
  const stale = delay(list({ ...reference, likes: 'Before the note' }));
  vi.mocked(api.list).mockReturnValueOnce(stale.reply);
  await changed();
  await page.type(NOTE, 'A later note');
  await wait(650);
  expect(api.annotate).toHaveBeenCalledOnce();
  vi.mocked(api.list).mockResolvedValue(list({ ...reference, likes: 'A later note' }, added));
  await stale.send();
  await wait(0);
  expect(page.all(NOTE)[0]).toHaveProperty('value', 'A later note');
  expect(page.text()).not.toContain('added-later.pdf');
  await wait(1_000);
  expect(page.all(NOTE)[0]).toHaveProperty('value', 'A later note');
  expect(page.text()).toContain('added-later.pdf');
  expect(api.list).toHaveBeenCalledTimes(3);
  expect(api.annotate).toHaveBeenCalledOnce();
});

it('an upload under way goes on through a change and a failed read, and finishes once', async () => {
  const { api, page, changed } = await ownPage();
  const transfer = delay(new Response());
  const put = vi.fn().mockReturnValue(transfer.reply);
  vi.stubGlobal('fetch', put);
  vi.mocked(api.parts).mockResolvedValueOnce(missingPart);
  await selectFile(page, pdf());
  await press(page, 'Upload');
  await wait(0);
  expect(put, 'setup: the file is on its way').toHaveBeenCalledOnce();
  vi.mocked(api.list).mockResolvedValue(list({ ...reference, status: 'pending' }, added));
  await changed();
  expect(page.text()).toContain('added-later.pdf');
  vi.mocked(api.list).mockResolvedValueOnce(offline);
  await changed();
  expect(page.text()).toContain('added-later.pdf');
  expect(api.complete).not.toHaveBeenCalled();
  await transfer.send();
  await wait(0);
  expect(put).toHaveBeenCalledOnce();
  expect(api.start).toHaveBeenCalledOnce();
  expect(api.complete).toHaveBeenCalledExactlyOnceWith(reference.referenceId, expect.any(String));
});

it("an answer asked for one client is never drawn on another client's page", async () => {
  const { api, page, props, changed, follows } = await ownPage(reference);
  const late = delay(list({ ...reference, originalName: 'first-client.pdf' }));
  vi.mocked(api.list).mockReturnValueOnce(late.reply);
  await changed();
  vi.mocked(api.list).mockResolvedValue(list(added));
  const other = '7a3c1f0e-0000-4000-8000-000000000002';
  await page.render(<ReferencesScreen {...props} clientId={other} />);
  await wait(0);
  expect(page.text()).toContain('added-later.pdf');
  expect(follows()).toEqual([`questionnaire:${other}`]);
  await late.send();
  await wait(1_000);
  expect(page.text()).toContain('added-later.pdf');
  expect(page.text()).not.toContain('first-client.pdf');
});

it('a refused read takes the files away and is not asked again', async () => {
  const { api, page, changed, sent } = await ownPage(reference);
  await page.type(NOTE, 'Half a sen');
  vi.mocked(api.list).mockResolvedValue({ ...refusal, code: 'SCOPE_NOT_GRANTED' });
  await changed();
  expect(page.find('[data-reference]')).toBeNull();
  expect(page.find('[data-outcome="denied"]')).not.toBeNull();
  await changed();
  await wait(FLOOR_MS * 3);
  expect(api.list).toHaveBeenCalledTimes(2);
  expect(sent()).toEqual([]);
});
