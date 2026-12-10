// SPDX-License-Identifier: AGPL-3.0-only
// Made-up files, drawn by the production components with the shared kit.
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@launchastro/ui';
import '../../apps/web/src/screens/brand-voice/references/references.css';
import '../../apps/web/src/styles/6-slice.css';
import { ReferencesList } from '../../apps/web/src/screens/brand-voice/references/References.tsx';
import { UploadPanel } from '../../apps/web/src/screens/brand-voice/references/UploadPanel.tsx';
import type {
  ReferencesApi,
  ReferenceSummary,
} from '../../apps/web/src/screens/brand-voice/references/api.ts';

const edge = new URLSearchParams(location.search).get('edge') === '1';
const base: ReferenceSummary = {
  referenceId: 'example-a',
  clientId: 'made-up-client',
  originalName: edge ? `${'r'.repeat(245)}.docx` : 'Writing examples.pdf',
  type: edge
    ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    : 'application/pdf',
  byteCount: 2048,
  status: 'ready',
  uploadedBy: 'made-up-person',
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-01T00:00:00Z',
  kind: 'writing',
  direction: 'keep',
  currentFit: 'current',
  likes: edge ? `https://example.test/${'a'.repeat(240)}` : 'Direct language and a welcoming tone.',
  dislikes: 'Long introductions.',
  desiredChanges: 'Use shorter headings.',
};
const references: readonly ReferenceSummary[] = [
  base,
  {
    ...base,
    referenceId: 'example-b',
    originalName: 'Outside inspiration.png',
    type: 'image/png',
    status: 'pending',
    kind: 'visual',
  },
];
const unavailable = () =>
  Promise.resolve({ unavailable: true, because: 'Made-up visual fixture.' } as const);
const api: ReferencesApi = {
  list: unavailable,
  start: unavailable,
  parts: unavailable,
  complete: unavailable,
  annotate: unavailable,
  signRead: unavailable,
  remove: unavailable,
};
const editable = new URLSearchParams(location.search).get('preview') !== '1';
const host = document.querySelector('#app');
if (host !== null)
  createRoot(host).render(
    <StrictMode>
      <section className="page stack reference-files" data-screen="brand-voice-references">
        <h1>References</h1>
        {editable ? (
          <UploadPanel
            api={api}
            resume={null}
            newOperationId={() => crypto.randomUUID()}
            onChanged={() => {}}
            onDone={() => {}}
          />
        ) : (
          <p>Preview. The client uploads files and adds notes.</p>
        )}
        <ReferencesList
          references={editable ? references : [base]}
          api={api}
          editable={editable}
          storage={sessionStorage}
          storageKey="made-up-reference-drafts"
          ownerKey="made-up-person"
          newOperationId={() => crypto.randomUUID()}
          onChanged={() => {}}
        />
      </section>
    </StrictMode>,
  );
