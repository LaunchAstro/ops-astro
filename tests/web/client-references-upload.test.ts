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
    const fetch: typeof globalThis.fetch = (url, init) => {
      sends.push(String(url));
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
    await run();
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
