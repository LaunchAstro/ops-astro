// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { SessionStore } from '../../apps/web/src/session/token.ts';
/* oxlint-disable max-lines-per-function -- related file-card behaviours share one describe block */
import { ReferencesList } from '../../apps/web/src/screens/brand-voice/references/References.tsx';
import type {
  ReferencesApi,
  ReferenceSummary,
} from '../../apps/web/src/screens/brand-voice/references/api.ts';
import { mount } from '../surfaces/mount.tsx';
const row: ReferenceSummary = {
  referenceId: 'ref-a',
  clientId: 'client-a',
  originalName: 'example.pdf',
  type: 'application/pdf',
  byteCount: 12,
  status: 'ready',
  uploadedBy: 'person-a',
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-01T00:00:00Z',
  kind: 'writing',
  direction: 'keep',
  currentFit: 'current',
  likes: 'Plain language',
  dislikes: '',
  desiredChanges: '',
};
const api = (): ReferencesApi => ({
  list: vi.fn(),
  start: vi.fn(),
  parts: vi.fn(),
  complete: vi.fn(),
  annotate: vi.fn(),
  signRead: vi.fn().mockResolvedValue({ unavailable: true, because: 'offline' }),
  remove: vi.fn().mockResolvedValue({ ok: true, value: {} }),
});
const props = () => ({
  references: [row],
  api: api(),
  editable: true,
  storage: sessionStorage,
  storageKey: 'reference-cards',
  ownerKey: 'person-a',
  newOperationId: () => 'intent-a',
  onChanged: vi.fn(),
});
describe('Reference file cards', () => {
  it('removes a file only after the client confirms', async () => {
    const options = props();
    const page = await mount(<ReferencesList {...options} />);
    expect(page.text()).toContain('example.pdf');
    await page.click('[data-reference-remove] button');
    expect(options.api.remove).not.toHaveBeenCalled();
    await page.click('[data-reference-confirm] button');
    expect(options.api.remove).toHaveBeenCalledWith('ref-a', 'intent-a');
    expect(options.onChanged).toHaveBeenCalled();
  });
  it('shows files and notes with Download and no editor or remove in the teammate preview', async () => {
    const options = props();
    const page = await mount(<ReferencesList {...options} editable={false} />);
    expect(page.text()).toContain('Plain language');
    expect(page.text()).toContain('Download');
    expect(page.all('textarea, [data-reference-remove], [data-reference-finish]')).toHaveLength(0);
    await page.click('[data-reference-download] button');
    expect(options.api.signRead).toHaveBeenCalledWith('ref-a');
    expect(options.api.annotate).not.toHaveBeenCalled();
  });
  it('offers Finish and Remove for an interrupted upload and never signs it', async () => {
    const options = props();
    const page = await mount(
      <ReferencesList {...options} references={[{ ...row, status: 'pending' }]} />,
    );
    expect(page.text()).toContain('Pending');
    expect(page.all('[data-reference-finish], [data-reference-remove]')).toHaveLength(2);
    expect(page.all('[data-reference-download] button')).toHaveLength(0);
  });
  it('drops a signed download that arrives after this tab signs out', async () => {
    const options = props();
    let finish: ((value: Awaited<ReturnType<ReferencesApi['signRead']>>) => void) | undefined;
    vi.mocked(options.api.signRead).mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const page = await mount(<ReferencesList {...options} editable={false} />);
    await page.click('[data-reference-download] button');
    new SessionStore(null).clear();
    await act(() => {
      finish?.({
        ok: true,
        value: {
          referenceId: 'ref-a',
          url: 'https://store.test/download',
          method: 'GET',
          expiresAt: '2099-01-01T00:00:00Z',
        },
      });
    });
    expect(click).not.toHaveBeenCalled();
    click.mockRestore();
  });
});
