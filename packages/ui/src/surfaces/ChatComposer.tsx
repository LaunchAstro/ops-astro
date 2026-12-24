// SPDX-License-Identifier: AGPL-3.0-only
import { useLayoutEffect, useRef, type ReactElement } from 'react';
import { Button } from '../kit/controls.tsx';
import { UnsentList } from './chat-outbox.tsx';
import {
  useChatWords,
  useChatPicker,
  onChatKey,
  type Words,
  type Picker,
  type ChatComposerProps,
} from './chat-editor.ts';
export type { ChatComposerProps, ChatBinding, ChatHit } from './chat-editor.ts';

function Suggestions({ picker }: { readonly picker: Picker }): ReactElement | null {
  const selected = useRef<HTMLButtonElement>(null);
  const activeKey = picker.choices[picker.active]?.key;
  useLayoutEffect(() => {
    selected.current?.scrollIntoView?.({ block: 'nearest' });
  }, [picker.active, activeKey]);
  if (!picker.open) return null;
  return (
    <div className="mention-menu ac">
      <div className="sb__k ac__h">
        {picker.kind === '@' ? 'People in this conversation' : 'Tasks'}
      </div>
      <ul
        className="menu"
        id={picker.id}
        role="listbox"
        aria-label={picker.kind === '@' ? 'People in this conversation' : 'Tasks'}
      >
        {picker.choices.map((choice, index) => (
          <li key={choice.key} role="presentation">
            <button
              className="menu__opt ac__o"
              type="button"
              role="option"
              ref={index === picker.active ? selected : null}
              aria-selected={index === picker.active}
              id={`${picker.id}-${index}`}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => picker.choose(index)}
            >
              {choice.name}
            </button>
          </li>
        ))}
        {picker.choices.length === 0 ? <li className="menu__empty">No matches</li> : null}
      </ul>
    </div>
  );
}

function ComposerFooter({
  words,
  picker,
}: {
  readonly words: Words;
  readonly picker: Picker;
}): ReactElement {
  return (
    <div className="composer__foot">
      <Button variant="ghost" onClick={() => picker.insert('@')}>
        @
      </Button>
      <Button variant="ghost" onClick={() => picker.insert('#')}>
        #
      </Button>
      <span className="field__hint composer__hint">
        Enter to send · Shift + Enter for a new line
      </span>
      <Button type="submit" variant="primary" disabled={words.box.text.trim() === ''}>
        Send
      </Button>
    </div>
  );
}

export function ChatComposer(props: ChatComposerProps): ReactElement {
  const words = useChatWords(props);
  const picker = useChatPicker(props, words);
  return (
    <>
      <UnsentList
        waiting={{ ...props.waiting, unsent: words.box.shown }}
        edit={{ open: words.box.text === '', take: words.take }}
      />
      <form
        className="comment-editor chat-composer"
        onSubmit={(event) => {
          event.preventDefault();
          words.send();
          picker.setCaret(0);
        }}
      >
        <Suggestions picker={picker} />
        <textarea
          ref={words.input}
          rows={1}
          className="input"
          aria-label={`Message ${props.name}`}
          placeholder={`Message ${props.name}`}
          value={words.box.text}
          aria-autocomplete="list"
          aria-controls={picker.open ? picker.id : undefined}
          aria-activedescendant={picker.active >= 0 ? `${picker.id}-${picker.active}` : undefined}
          onSelect={(event) => picker.setCaret(event.currentTarget.selectionStart)}
          onChange={(event) => picker.change(event.target.value, event.target.selectionStart)}
          onKeyDown={(event) => onChatKey(event, words, picker)}
        />
        <ComposerFooter words={words} picker={picker} />
      </form>
    </>
  );
}
