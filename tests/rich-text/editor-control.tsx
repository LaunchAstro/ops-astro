// SPDX-License-Identifier: AGPL-3.0-only
import type { Mounted } from '../surfaces/mount.tsx';
import type { parseEditorMarkdown } from '../../packages/ui/src/rich-text/bridge.ts';

export interface EditorControl {
  readonly state: {
    readonly doc: ReturnType<typeof parseEditorMarkdown>;
    readonly schema: Parameters<typeof parseEditorMarkdown>[0];
  };
  readonly commands: {
    readonly selectAll: () => boolean;
    readonly toggleHeading: (attributes: { level: 1 | 2 | 3 }) => boolean;
    readonly insertContent: (text: string | object) => boolean;
    readonly setContent: (text: object, options?: { emitUpdate: boolean }) => boolean;
    readonly setTextSelection: (position: number | { from: number; to: number }) => boolean;
    readonly undo: () => boolean;
    readonly redo: () => boolean;
    readonly focus: () => boolean;
  };
}

function supplyRangeGeometry(): void {
  // jsdom has no layout for DOM ranges. Browser proofs exercise actual geometry.
  if (typeof Range.prototype.getClientRects !== 'function')
    Object.defineProperty(Range.prototype, 'getClientRects', {
      configurable: true,
      value: () => [],
    });
  if (typeof Range.prototype.getBoundingClientRect !== 'function')
    Object.defineProperty(Range.prototype, 'getBoundingClientRect', {
      configurable: true,
      value: () => new DOMRect(),
    });
}

export function editorOf(mounted: Mounted): EditorControl {
  supplyRangeGeometry();
  // Tiptap deliberately exposes the actual editor on its DOM node for tests.
  const element = mounted.find('[role="textbox"][contenteditable]') as
    (HTMLElement & { editor: EditorControl }) | null;
  if (element === null) throw new Error('The real editable document did not mount.');
  return element.editor;
}

export function deferredSave() {
  let accept: (() => void) | undefined;
  let refuse: ((reason: Error) => void) | undefined;
  const promise = new Promise<void>((resolve, reject) => {
    accept = resolve;
    refuse = reject;
  });
  return {
    promise,
    resolve: () => {
      if (accept === undefined) throw new Error('Missing resolver');
      accept();
    },
    reject: (reason: Error) => {
      if (refuse === undefined) throw new Error('Missing rejector');
      refuse(reason);
    },
  };
}
