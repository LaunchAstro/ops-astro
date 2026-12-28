// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useId, useRef, useState, type ReactElement } from 'react';
import { useEditorState } from '@tiptap/react';
import type { Editor } from '@tiptap/core';
import { allowedHref } from '../../../core-wire/src/index.ts';
import { Button } from '../kit/controls.tsx';
import { Icon, type GlyphName } from '../primitives/Icon.tsx';
import { FieldError } from '../primitives/Absence.tsx';

const format = (
  label: string,
  pressed: boolean,
  run: () => void,
  content: ReactElement,
): ReactElement => (
  <Button variant="ghost" size="sm" aria-label={label} pressed={pressed} onClick={run}>
    {content}
  </Button>
);
const glyph = (name: GlyphName): ReactElement => <Icon name={name} size="xs" />;

// eslint-disable-next-line max-lines-per-function -- JSX controls share the toolbar selection and popover state.
export function Toolbar({
  editor,
  disabled = false,
}: {
  readonly editor: Editor;
  readonly disabled?: boolean;
}): ReactElement {
  const state = useEditorState({
    editor,
    selector: ({ editor: current }) => ({
      bold: current.isActive('bold'),
      italic: current.isActive('italic'),
      underline: current.isActive('underline'),
      quote: current.isActive('blockquote'),
      bullets: current.isActive('bulletList'),
      numbers: current.isActive('orderedList'),
      link: current.isActive('link'),
      heading: [1, 2, 3].find((level) => current.isActive('heading', { level })) ?? 0,
    }),
  });
  const [headingOpen, setHeadingOpen] = useState(false);
  const [linkOpen, setLinkOpen] = useState(false);
  const [address, setAddress] = useState('');
  const [error, setError] = useState<string>();
  const selection = useRef({ from: 1, to: 1 });
  const menu = useRef<HTMLDivElement>(null);
  const linkInput = useRef<HTMLInputElement>(null);
  const id = useId();
  useEffect(() => {
    if (headingOpen)
      (menu.current?.querySelector('[aria-selected="true"]') as HTMLElement | null)?.focus();
  }, [headingOpen]);
  useEffect(() => {
    if (linkOpen) linkInput.current?.focus();
  }, [linkOpen]);
  const applyLink = (): void => {
    if (!allowedHref(address, 'team')) {
      setError('Use an https:, mailto: or in-product address.');
      return;
    }
    const chain = editor.chain().focus().setTextSelection(selection.current);
    // A caret inside a link changes that link: with nothing selected, `setLink` would only set
    // the address for the next typing and leave the linked words on the old one.
    const caret = selection.current.from === selection.current.to;
    (caret ? chain.extendMarkRange('link') : chain).setLink({ href: address }).run();
    setLinkOpen(false);
    setError(undefined);
  };
  return (
    <div
      className="drt__bar"
      inert={disabled}
      role="toolbar"
      aria-label="Formatting"
      onMouseDown={(event) => {
        if ((event.target as HTMLElement).closest('button') !== null) event.preventDefault();
      }}
    >
      {format(
        'Bold',
        state.bold,
        () => {
          editor.chain().focus().toggleBold().run();
        },
        <b aria-hidden="true">B</b>,
      )}
      {format(
        'Italic',
        state.italic,
        () => {
          editor.chain().focus().toggleItalic().run();
        },
        <i aria-hidden="true">I</i>,
      )}
      {format(
        'Underline',
        state.underline,
        () => {
          editor.chain().focus().toggleUnderline().run();
        },
        <u aria-hidden="true">U</u>,
      )}
      <span className="sel drt__h">
        <Button
          variant="ghost"
          size="sm"
          aria-label="Text style"
          aria-haspopup="listbox"
          aria-expanded={headingOpen}
          aria-controls={`${id}-headings`}
          pressed={state.heading !== 0}
          onClick={() => {
            setHeadingOpen(!headingOpen);
            setLinkOpen(false);
          }}
        >
          <span>{state.heading === 0 ? 'H' : `H${state.heading}`}</span>
          <span className="sel__caret" aria-hidden="true" />
        </Button>
        {headingOpen ? (
          <div
            ref={menu}
            id={`${id}-headings`}
            className="menu menu--select drt__styles"
            role="listbox"
            aria-label="Text style"
            onBlur={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null))
                setHeadingOpen(false);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                setHeadingOpen(false);
                editor.commands.focus();
              }
              if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
                event.preventDefault();
                const choices = [
                  ...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="option"]'),
                ];
                const at = choices.indexOf(document.activeElement as HTMLButtonElement);
                const next =
                  event.key === 'Home'
                    ? 0
                    : event.key === 'End'
                      ? 3
                      : (at + (event.key === 'ArrowDown' ? 1 : -1) + 4) % 4;
                choices[next]?.focus();
              }
            }}
          >
            {([0, 1, 2, 3] as const).map((level) => (
              <button
                key={level}
                type="button"
                role="option"
                aria-selected={state.heading === level}
                className={`menu__opt drt__opt--${level === 0 ? 'p' : `h${level}`}`}
                onClick={() => {
                  const chain = editor.chain().focus();
                  if (level === 0) chain.setParagraph().run();
                  else chain.setHeading({ level }).run();
                  setHeadingOpen(false);
                }}
              >
                <span>{level === 0 ? 'Normal text' : `Heading ${level}`}</span>
                {state.heading === level ? (
                  <span className="menu__check">
                    <Icon name="check" size="xs" />
                  </span>
                ) : null}
              </button>
            ))}
          </div>
        ) : null}
      </span>
      {format(
        'Quote',
        state.quote,
        () => {
          editor.chain().focus().toggleBlockquote().run();
        },
        glyph('quote'),
      )}
      {format(
        'Bulleted list',
        state.bullets,
        () => {
          editor.chain().focus().toggleBulletList().run();
        },
        glyph('list'),
      )}
      {format(
        'Numbered list',
        state.numbers,
        () => {
          editor.chain().focus().toggleOrderedList().run();
        },
        glyph('list-ordered'),
      )}
      {format(
        'Link',
        state.link,
        () => {
          selection.current = { from: editor.state.selection.from, to: editor.state.selection.to };
          setAddress(String(editor.getAttributes('link')['href'] ?? ''));
          setLinkOpen(!linkOpen);
          setHeadingOpen(false);
          setError(undefined);
        },
        glyph('link'),
      )}
      {linkOpen ? (
        <span className="drt__link">
          <input
            ref={linkInput}
            id={`${id}-link`}
            className="input"
            aria-label="Link address"
            placeholder="Paste a link, then Enter"
            value={address}
            aria-invalid={error !== undefined}
            aria-describedby={error === undefined ? undefined : `${id}-link-error`}
            onChange={(event) => {
              setAddress(event.target.value);
              setError(undefined);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                event.stopPropagation();
                applyLink();
              }
              if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                setLinkOpen(false);
                editor.commands.focus();
              }
            }}
          />
          {error === undefined ? null : <FieldError controlId={`${id}-link`} say={error} />}
        </span>
      ) : null}
    </div>
  );
}
