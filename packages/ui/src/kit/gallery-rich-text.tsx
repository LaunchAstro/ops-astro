// SPDX-License-Identifier: AGPL-3.0-only
import { useState, type ReactElement } from 'react';
import type { GalleryEntry } from './gallery-entry.ts';
import { Button } from './controls.tsx';
import { RichTextView } from '../rich-text/RichTextView.tsx';
import { RichTextEditorLazy } from '../rich-text/RichTextEditorLazy.tsx';

const SAMPLE =
  '## Plan\n\nLead with **the question** and a *clear answer*. Keep ++the promise++.\n\n> Make the next step easy.\n\n- Explain the work\n- Link to [the brief](https://example.com)';

function Demo({
  dark = false,
  phone = false,
}: {
  readonly dark?: boolean;
  readonly phone?: boolean;
}): ReactElement {
  const [value, setValue] = useState(SAMPLE);
  const [editing, setEditing] = useState(false);
  return (
    <div
      data-theme={dark ? 'dark' : 'light'}
      className={`rich-text-gallery${phone ? ' rich-text-gallery--phone' : ''}`}
    >
      {editing ? (
        <RichTextEditorLazy
          value={value}
          surface="description"
          ariaLabel="Description"
          placeholder="Write a description"
          onSave={(markdown) => {
            setValue(markdown);
            setEditing(false);
            return Promise.resolve();
          }}
          onCancel={() => {
            setEditing(false);
          }}
        />
      ) : (
        <>
          <RichTextView source={value} audience="team" />
          <Button
            variant="ghost"
            onClick={() => {
              setEditing(true);
            }}
          >
            Edit text
          </Button>
        </>
      )}
    </div>
  );
}

export const RICH_TEXT_GALLERY: readonly GalleryEntry[] = [
  {
    id: 'RICH-TEXT',
    name: 'Rich text',
    interactive: true,
    states: [
      { label: 'Light, read and edit', render: () => <Demo /> },
      { label: 'Dark, read and edit', render: () => <Demo dark /> },
      { label: 'Phone width, read and edit', render: () => <Demo phone /> },
    ],
  },
];
