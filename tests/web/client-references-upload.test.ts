// SPDX-License-Identifier: AGPL-3.0-only
/* oxlint-disable max-lines-per-function -- the disconnect test follows one multipart attempt through retry */
import { describe, expect, it, vi } from 'vitest';
import {
  MAX_REFERENCE_BYTES,
  uploadRefusal,
  uploadReference,
  type ReferenceUploads,
  type UploadAttempt,
} from '../../apps/web/src/screens/brand-voice/references/upload.ts';

const attempt = (): UploadAttempt => ({ startId: 'start-a', completeId: 'complete-a' });
const file = () => new File(['%PDF-1234567'], 'example.pdf', { type: 'application/pdf' });
const signed = (partNumber: number) => ({
  partNumber,
  url: `https://store.test/${String(partNumber)}`,
  method: 'PUT',
  expiresAt: '2099-01-01T00:00:00Z',
});
describe('Reference uploads', () => {
  it('names a refused type and size before an upload starts', () => {
    expect(uploadRefusal({ size: 1, type: 'application/x-executable' })).toContain('type');
    expect(uploadRefusal({ size: MAX_REFERENCE_BYTES + 1, type: 'application/pdf' })).toContain(
      '25 MB',
    );
  });
  it('sends the exact bytes for each signed part, including a short final part', async () => {
    const put = vi.fn<typeof fetch>().mockResolvedValue(new Response());
    const parts = { partBytes: 3, held: [], signed: [signed(2), signed(1)] };
    await uploadReference({
      file: new File([Uint8Array.of(0, 255, 1, 128, 42)], 'parts.pdf', { type: 'application/pdf' }),
      attempt: { ...attempt(), handle: { referenceId: 'ref-a', partBytes: 3 } },
      api: {
        start: vi.fn(),
        parts: vi.fn().mockResolvedValue({ ok: true, value: parts }),
        complete: vi.fn().mockResolvedValue({ ok: true, value: {} }),
      },
      fetch: put,
      signal: new AbortController().signal,
      onProgress: () => {},
    });
    const received = put.mock.calls.map(([url, init]) => {
      const body = init?.body;
      return [url, body instanceof ArrayBuffer ? [...new Uint8Array(body)] : []];
    });
    expect(received).toHaveLength(2);
    expect(received).toContainEqual([signed(1).url, [0, 255, 1]]);
    expect(received).toContainEqual([signed(2).url, [128, 42]]);
  });
  it('after a disconnect asks for held parts and sends only the rest', async () => {
    let stored = false;
    const api: ReferenceUploads = {
      start: vi.fn().mockResolvedValue({ ok: true, value: { referenceId: 'ref-a', partBytes: 6 } }),
      parts: vi.fn().mockImplementation(() =>
        Promise.resolve({
          ok: true,
          value: stored
            ? {
                partBytes: 6,
                held: [{ partNumber: 1, byteCount: 6 }],
                signed: [signed(2)],
              }
            : {
                partBytes: 6,
                held: [],
                signed: [signed(1), signed(2)],
              },
        }),
      ),
      complete: vi.fn().mockResolvedValue({ ok: true, value: {} }),
    };
    const sends: string[] = [];
    let disconnect = true;
    const fetch: typeof globalThis.fetch = function (this: unknown, url, init) {
      if (this !== undefined && this !== globalThis) throw new TypeError('Illegal invocation');
      sends.push(String(url));
      expect(init?.method).toBe('PUT');
      expect(init?.credentials).toBe('omit');
      expect(init?.redirect).toBe('error');
      if (String(url).endsWith('/1')) {
        stored = true;
        return Promise.resolve(new Response(null, { status: 200 }));
      }
      if (disconnect) throw new TypeError('offline');
      return Promise.resolve(new Response(null, { status: 200 }));
    };
    const held = attempt();
    const run = () =>
      uploadReference({
        file: file(),
        api,
        attempt: held,
        fetch,
        onProgress: () => {},
        signal: new AbortController().signal,
      });
    await expect(run()).rejects.toThrow();
    disconnect = false;
    await expect(run()).resolves.toBe('uploaded');
    expect(api.start).toHaveBeenCalledTimes(1);
    expect(sends.filter((url) => url.endsWith('/1'))).toHaveLength(1);
    expect(api.complete).toHaveBeenCalledWith('ref-a', 'complete-a');
  });
  it('sends no bytes or completion when the tab owner departs during the parts read', async () => {
    let current = true;
    const api: ReferenceUploads = {
      start: vi.fn().mockResolvedValue({ ok: true, value: { referenceId: 'ref-a', partBytes: 6 } }),
      parts: vi.fn().mockImplementation(() => {
        current = false;
        return Promise.resolve({
          ok: true,
          value: { partBytes: 6, held: [], signed: [signed(1), signed(2)] },
        });
      }),
      complete: vi.fn(),
    };
    const fetch = vi.fn<typeof globalThis.fetch>();
    await expect(
      uploadReference({
        file: file(),
        api,
        attempt: attempt(),
        fetch,
        signal: new AbortController().signal,
        onProgress: () => {},
        isCurrent: () => current,
      }),
    ).rejects.toThrow('earlier session');
    expect(fetch).not.toHaveBeenCalled();
    expect(api.complete).not.toHaveBeenCalled();
  });
  it.each([
    ['abort', 'read'],
    ['owner change', 'read'],
    ['truncated bytes', 'read'],
    ['abort', 'PUT'],
    ['owner change', 'PUT'],
  ])('stops on %s during the part %s', async (cause, stage) => {
    const controller = new AbortController();
    let current = true;
    const onProgress = vi.fn();
    const selected = file();
    const partBytes = selected.size;
    const complete = vi.fn().mockResolvedValue({ ok: true, value: {} });
    const interrupt = () => {
      if (cause === 'abort') controller.abort();
      if (cause === 'owner change') current = false;
    };
    if (stage === 'read') {
      const part = selected.slice();
      vi.spyOn(selected, 'slice').mockReturnValue(part);
      vi.spyOn(part, 'arrayBuffer').mockImplementation(async () => {
        const bytes = await selected.arrayBuffer();
        interrupt();
        return cause === 'truncated bytes' ? bytes.slice(1) : bytes;
      });
    }
    const put = vi.fn(() => {
      if (stage === 'PUT') interrupt();
      if (controller.signal.aborted) return Promise.reject(controller.signal.reason);
      return Promise.resolve(new Response());
    });
    const run = uploadReference({
      file: selected,
      attempt: attempt(),
      api: {
        start: vi.fn().mockResolvedValue({ ok: true, value: { referenceId: 'ref-a', partBytes } }),
        parts: vi.fn().mockResolvedValue({
          ok: true,
          value: { partBytes, held: [], signed: [signed(1)] },
        }),
        complete,
      },
      fetch: put,
      onProgress,
      signal: controller.signal,
      isCurrent: () => current,
    });
    if (cause === 'abort') await expect(run).rejects.toMatchObject({ name: 'AbortError' });
    else if (cause === 'truncated bytes') await expect(run).rejects.toThrow('interrupted');
    else await expect(run).rejects.toThrow('earlier session');
    expect(put).toHaveBeenCalledTimes(stage === 'read' ? 0 : 1);
    expect(onProgress).not.toHaveBeenCalledWith(partBytes);
    expect(complete).not.toHaveBeenCalled();
  });
  it.each(['parts', 'complete'])('never treats UPLOAD_NOT_OPEN at %s as success', async (step) => {
    const held = attempt();
    const closed = { refused: true, code: 'UPLOAD_NOT_OPEN', names: [], fixes: [] } as const;
    const api: ReferenceUploads = {
      start: vi
        .fn()
        .mockResolvedValue({ ok: true, value: { referenceId: 'ref-a', partBytes: 12 } }),
      parts: vi.fn().mockResolvedValue(
        step === 'parts'
          ? closed
          : {
              ok: true,
              value: { partBytes: 12, held: [{ partNumber: 1, byteCount: 12 }], signed: [] },
            },
      ),
      complete: vi
        .fn()
        .mockResolvedValueOnce({ unavailable: true, because: 'offline' })
        .mockResolvedValue(closed),
    };
    const run = () =>
      uploadReference({
        file: file(),
        api,
        attempt: held,
        fetch: vi.fn(),
        onProgress: () => {},
        signal: new AbortController().signal,
      });
    if (step === 'complete') await expect(run()).resolves.toBe('interrupted');
    await expect(run()).resolves.toBe('closed');
    expect(api.start).toHaveBeenCalledOnce();
    expect(api.parts).toHaveBeenCalledOnce();
    expect(api.complete).toHaveBeenCalledTimes(step === 'parts' ? 0 : 2);
    if (step === 'complete')
      expect(vi.mocked(api.complete).mock.calls[1]).toEqual(['ref-a', 'complete-a']);
  });
  it.each(['abort', 'owner change'])('retires a replayed completion after an %s', async (cause) => {
    const attemptIds = attempt();
    const controller = new AbortController();
    let current = true;
    const api: ReferenceUploads = {
      start: vi
        .fn()
        .mockResolvedValue({ ok: true, value: { referenceId: 'ref-a', partBytes: 12 } }),
      parts: vi.fn().mockResolvedValue({
        ok: true,
        value: { partBytes: 12, held: [{ partNumber: 1, byteCount: 12 }], signed: [] },
      }),
      complete: vi
        .fn()
        .mockRejectedValueOnce(new TypeError('offline'))
        .mockImplementation(() => {
          if (cause === 'abort') controller.abort();
          else current = false;
          return Promise.resolve({ ok: true, value: {} });
        }),
    };
    const selected = file();
    const run = () =>
      uploadReference({
        file: selected,
        api,
        attempt: attemptIds,
        fetch: vi.fn(),
        onProgress: () => {},
        signal: controller.signal,
        isCurrent: () => current,
      });
    await expect(run()).rejects.toThrow('offline');
    if (cause === 'abort') await expect(run()).rejects.toMatchObject({ name: 'AbortError' });
    else await expect(run()).rejects.toThrow('earlier session');
    await expect(run()).rejects.toThrow();
    expect(api.parts).toHaveBeenCalledOnce();
    expect(api.complete).toHaveBeenCalledTimes(2);
  });
  it('sends at most four parts together even when the store signs more', async () => {
    const stored = new Set<number>();
    let running = 0;
    let peak = 0;
    const api: ReferenceUploads = {
      start: vi.fn().mockResolvedValue({ ok: true, value: { referenceId: 'ref-a', partBytes: 6 } }),
      parts: vi.fn().mockImplementation(() =>
        Promise.resolve({
          ok: true,
          value: {
            partBytes: 6,
            held: [...stored].map((partNumber) => ({ partNumber, byteCount: 6 })),
            signed: [1, 2, 3, 4, 5].map((partNumber) => signed(partNumber)),
          },
        }),
      ),
      complete: vi.fn().mockResolvedValue({ ok: true, value: {} }),
    };
    const fetch: typeof globalThis.fetch = async (url) => {
      running += 1;
      peak = Math.max(peak, running);
      await Promise.resolve();
      stored.add(Number(new URL(String(url)).pathname.slice(1)));
      running -= 1;
      return new Response(null, { status: 200 });
    };
    await uploadReference({
      file: new File(['x'.repeat(30)], 'parts.pdf', { type: 'application/pdf' }),
      api,
      attempt: attempt(),
      fetch,
      signal: new AbortController().signal,
      onProgress: () => {},
    });
    expect(peak).toBe(4);
    expect(stored.size).toBe(5);
    expect(api.complete).toHaveBeenCalledTimes(1);
  });
});
