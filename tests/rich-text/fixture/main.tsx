// SPDX-License-Identifier: AGPL-3.0-only
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Button, RichTextEditorLazy, RichTextView } from '../../../packages/ui/src/index.ts';

function Proof() {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(
    '# Plan\n\nWords with **bold**, *italic* and ++underline++.\n\n- First\n  - Nested\n\n[Example](https://example.com)',
  );
  return (
    <main className="rich-text-gallery">
      <h1>Rich text proof</h1>
      <Button
        onClick={() => {
          document.documentElement.dataset['theme'] =
            document.documentElement.dataset['theme'] === 'dark' ? 'light' : 'dark';
        }}
      >
        Change theme
      </Button>
      <Button
        onClick={() => {
          setEditing(true);
        }}
      >
        Edit text
      </Button>
      {editing ? (
        <RichTextEditorLazy
          value={value}
          surface="description"
          ariaLabel="Description"
          onSave={async (markdown) => {
            if (new URLSearchParams(window.location.search).has('hold-save'))
              await new Promise<void>((resolve) => {
                window.addEventListener('rich-text-save-release', () => resolve(), { once: true });
              });
            setValue(markdown);
            setEditing(false);
          }}
          onCancel={() => {
            setEditing(false);
          }}
        />
      ) : (
        <RichTextView source={value} audience="team" />
      )}
      <pre data-saved-markdown="">{value}</pre>
    </main>
  );
}

const root = document.querySelector('#root');
if (root === null) throw new Error('Missing proof root');
createRoot(root).render(<Proof />);
