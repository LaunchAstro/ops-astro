// SPDX-License-Identifier: AGPL-3.0-only
import type { ReactElement } from 'react';

export interface RichTextEditorProps {
  readonly value: string;
  readonly surface: 'description' | 'docs_page';
  readonly onSave: (markdown: string) => Promise<unknown>;
  readonly onCancel?: () => void;
  readonly placeholder?: string;
  readonly ariaLabel: string;
}

export function RichTextEditor({ value, ariaLabel }: RichTextEditorProps): ReactElement {
  return <textarea defaultValue={value} aria-label={ariaLabel} />;
}
