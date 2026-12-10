// SPDX-License-Identifier: AGPL-3.0-only
import type { ReactElement, ReactNode } from 'react';

export interface RichTextViewProps {
  readonly source: string;
  readonly audience?: 'team' | 'client';
  readonly empty?: ReactNode;
}

export function RichTextView({ source, empty }: RichTextViewProps): ReactElement {
  return <div>{source || empty}</div>;
}
