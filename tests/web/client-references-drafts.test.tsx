// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
/* oxlint-disable max-lines-per-function -- the serial-save and remount cases share the draft harness */
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ReferenceNotesFields,
  type ReferenceNotes,
} from '../../apps/web/src/screens/brand-voice/references/notes.tsx';
import {
  useReferenceNotes,
  type NoteOptions,
} from '../../apps/web/src/screens/brand-voice/references/use-notes.ts';
import { mount, type Mounted } from '../surfaces/mount.tsx';

const notes: ReferenceNotes = {
  kind: '',
  direction: '',
  currentFit: '',
  likes: '',
  dislikes: '',
  desiredChanges: '',
};
function Editor(props: NoteOptions) {
  const state = useReferenceNotes(props);
  return (
    <>
      <ReferenceNotesFields notes={state.notes} disabled={!props.enabled} onChange={state.edit} />
      <p>{state.status}</p>
      <button data-retry onClick={state.retry}>
        Retry
      </button>
    </>
  );
}
const tick = async (ms: number) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};
/** Types into "What you dislike", the second text box. */
const dislike = async (page: Mounted, value: string) =>
  await page.type(`[id="${page.all('textarea')[1]!.id}"]`, value);
afterEach(() => {
  vi.useRealTimers();
  sessionStorage.clear();
});

describe('Reference note drafts', () => {
  it('waits 650 ms, keeps a failed draft across reload and retries the same intent', async () => {
    vi.useFakeTimers();
    const save = vi
      .fn()
      .mockResolvedValueOnce({ unavailable: true, because: 'offline' })
      .mockResolvedValue({ ok: true, value: {} });
    const options: NoteOptions = {
      referenceId: 'ref-a',
      ownerKey: 'person-a',
      storage: sessionStorage,
      storageKey: 'reference-test-owner',
      notes,
      enabled: true,
      newOperationId: () => 'intent-a',
      save,
    };
    const page = await mount(<Editor {...options} />);
    await page.type('textarea', 'Keep the plain wording');
    await tick(649);
    expect(save).not.toHaveBeenCalled();
    await tick(1);
    expect(save).toHaveBeenCalledWith('likes', 'Keep the plain wording', 'intent-a');
    expect(page.text()).toContain('Not saved');
    expect(sessionStorage.getItem(options.storageKey)).toContain('Keep the plain wording');
    await page.unmount();
    const reopened = await mount(<Editor {...options} />);
    expect((reopened.find('textarea') as HTMLTextAreaElement).value).toBe('Keep the plain wording');
    await reopened.click('[data-retry]');
    await tick(0);
    expect(save.mock.calls[1]).toEqual(save.mock.calls[0]);
    expect(reopened.text()).toContain('Saved');
    expect(sessionStorage.getItem(options.storageKey) ?? '').not.toContain(
      'Keep the plain wording',
    );
  });

  it('an older save never clears a newer edit and saves are serial', async () => {
    vi.useFakeTimers();
    let finish: ((value: unknown) => void) | undefined;
    const save = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      )
      .mockResolvedValue({ ok: true, value: {} });
    let ids = 0;
    const page = await mount(
      <Editor
        referenceId="ref-a"
        ownerKey="person-a"
        storage={sessionStorage}
        storageKey="reference-test-owner"
        notes={notes}
        enabled
        newOperationId={() => `intent-${++ids}`}
        save={save}
      />,
    );
    await page.type('textarea', 'First');
    await tick(650);
    await page.type('textarea', 'Newest');
    await tick(650);
    expect(save).toHaveBeenCalledTimes(1);
    await act(() => {
      finish?.({ ok: true, value: {} });
    });
    await tick(0);
    expect(save.mock.calls.map((args) => args[1])).toEqual(['First', 'Newest']);
    expect((page.find('textarea') as HTMLTextAreaElement).value).toBe('Newest');
  });

  it('saves when the wait ends though the clock reads a moment short of it', async () => {
    vi.useFakeTimers();
    const save = vi.fn().mockResolvedValue({ ok: true, value: {} });
    const page = await mount(
      <Editor
        referenceId="ref-a"
        ownerKey="person-a"
        storage={sessionStorage}
        storageKey="reference-test-owner"
        notes={notes}
        enabled
        newOperationId={() => 'intent-a'}
        save={save}
      />,
    );
    await page.type('textarea', 'Keep the examples');
    // A timer may fire up to a millisecond before `Date.now()` says its wait is over.
    vi.setSystemTime(Date.now() - 1);
    await tick(650);
    expect(save.mock.calls).toEqual([['likes', 'Keep the examples', 'intent-a']]);
    expect(page.text()).toContain('Saved');
  });

  it('an edit made while a save is out waits its own 650 ms', async () => {
    vi.useFakeTimers();
    let finish: ((value: unknown) => void) | undefined;
    const save = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      )
      .mockResolvedValue({ ok: true, value: {} });
    let ids = 0;
    const page = await mount(
      <Editor
        referenceId="ref-a"
        ownerKey="person-a"
        storage={sessionStorage}
        storageKey="reference-test-owner"
        notes={notes}
        enabled
        newOperationId={() => `intent-${++ids}`}
        save={save}
      />,
    );
    await page.type('textarea', 'First');
    await tick(650);
    await page.type('textarea', 'Half a sen');
    await act(() => {
      finish?.({ ok: true, value: {} });
    });
    await tick(649);
    expect(save.mock.calls.map((args) => args[1])).toEqual(['First']);
    await tick(1);
    expect(save.mock.calls.map((args) => args[1])).toEqual(['First', 'Half a sen']);
  });

  /** The editor over one file, its saves landing unless told otherwise, each edit with its own id. */
  const file = () => {
    const save = vi.fn<NoteOptions['save']>().mockResolvedValue({ ok: true, value: {} });
    let ids = 0;
    const options: NoteOptions = {
      referenceId: 'ref-a',
      ownerKey: 'person-a',
      storage: sessionStorage,
      storageKey: 'reference-test-owner',
      notes,
      enabled: true,
      newOperationId: () => `intent-${++ids}`,
      save,
    };
    return { save, options };
  };
  const offline = { unavailable: true, because: 'offline' } as const;

  it('a wait that ends while notes are off is saved once they are on again', async () => {
    vi.useFakeTimers();
    const { save, options } = file();
    const page = await mount(<Editor {...options} />);
    await page.type('textarea', 'Keep the examples');
    await page.render(<Editor {...options} enabled={false} />);
    await tick(650);
    expect(save).not.toHaveBeenCalled();
    await page.render(<Editor {...options} />);
    await tick(0);
    expect(save.mock.calls).toEqual([['likes', 'Keep the examples', 'intent-1']]);
    expect(page.text()).toContain('Saved');
  });

  it('notes on again inside the wait leave the wait as it was', async () => {
    vi.useFakeTimers();
    const { save, options } = file();
    const page = await mount(<Editor {...options} />);
    await page.type('textarea', 'Half a sen');
    await page.render(<Editor {...options} enabled={false} />);
    await page.render(<Editor {...options} />);
    await tick(649);
    expect(save).not.toHaveBeenCalled();
    await tick(1);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('two fields edited one after the other are both saved, each once', async () => {
    vi.useFakeTimers();
    const { save, options } = file();
    const page = await mount(<Editor {...options} />);
    await page.type('textarea', 'Plain words');
    await tick(300);
    await dislike(page, 'Long pages');
    await tick(650);
    expect(save.mock.calls).toEqual([
      ['likes', 'Plain words', 'intent-1'],
      ['dislikes', 'Long pages', 'intent-2'],
    ]);
    await tick(2_000);
    expect(save).toHaveBeenCalledTimes(2);
  });

  it('leaving inside the wait sends nothing, and the note is "Not saved" on return', async () => {
    vi.useFakeTimers();
    const { save, options } = file();
    const page = await mount(<Editor {...options} />);
    await page.type('textarea', 'Typed and left');
    await tick(300);
    await page.unmount();
    await tick(2_000);
    const back = await mount(<Editor {...options} />);
    await tick(2_000);
    expect(save).not.toHaveBeenCalled();
    expect((back.find('textarea') as HTMLTextAreaElement).value).toBe('Typed and left');
    expect(back.text()).toContain('Not saved');
  });

  it('a newer list keeps a failed note, follows the other fields and sends nothing', async () => {
    vi.useFakeTimers();
    const { save, options } = file();
    save.mockResolvedValueOnce(offline);
    const page = await mount(<Editor {...options} />);
    await page.type('textarea', 'Mine');
    await tick(650);
    const newer = { ...notes, likes: 'From another tab', dislikes: 'Long pages' };
    await page.render(<Editor {...options} notes={newer} />);
    await tick(2_000);
    expect(save).toHaveBeenCalledOnce();
    const boxes = page.all('textarea') as readonly HTMLTextAreaElement[];
    expect(boxes.map((box) => box.value)).toEqual(['Mine', 'Long pages', '']);
    expect(page.text()).toContain('Not saved');
  });

  it('a failed note beside a new edit is not sent by itself', async () => {
    vi.useFakeTimers();
    const { save, options } = file();
    save.mockResolvedValueOnce(offline);
    const page = await mount(<Editor {...options} />);
    await page.type('textarea', 'Failed');
    await tick(650);
    await dislike(page, 'New');
    await tick(2_000);
    expect(save.mock.calls).toEqual([
      ['likes', 'Failed', 'intent-1'],
      ['dislikes', 'New', 'intent-2'],
    ]);
    expect(page.text()).toContain('Not saved');
  });
});
