// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import type { Teammate, Unsent } from '../state/team.ts';
import { useBox, type Waiting } from './chat-outbox.tsx';

export interface ChatBinding {
  readonly id: string;
  readonly name: string;
  readonly start: number;
  readonly end: number;
}
export interface ChatHit {
  readonly key: string;
  readonly title: string | null;
}
export interface ChatComposerProps {
  readonly name: string;
  readonly people: readonly Teammate[];
  readonly waiting: Waiting;
  readonly onSend: (body: string, mentions?: readonly string[], parentId?: string) => void;
  readonly searchTasks: (query: string) => Promise<readonly ChatHit[]>;
  readonly translateMentions: (
    before: string,
    after: string,
    bindings: readonly ChatBinding[],
    names: readonly string[],
    caret?: number,
  ) => readonly ChatBinding[];
  readonly seedMentions: (
    body: string,
    ids: readonly string[],
    people: readonly Teammate[],
  ) => readonly ChatBinding[];
}

function useTaskSuggestions(query: string | null, search: ChatComposerProps['searchTasks']) {
  const [answer, setAnswer] = useState<{
    readonly query: string;
    readonly hits: readonly ChatHit[];
  } | null>(null);
  useEffect(() => {
    if (query === null) return;
    let current = true;
    void search(query)
      .then((hits) => {
        if (current) setAnswer({ query, hits });
        return hits;
      })
      .catch(() => {
        if (current) setAnswer({ query, hits: [] });
        return [];
      });
    return () => {
      current = false;
    };
  }, [query, search]);
  return answer?.query === query ? answer.hits : [];
}

export function useChatWords(props: ChatComposerProps) {
  const box = useBox(props.waiting, props.onSend);
  const names = props.people.map((person) => person.name);
  const input = useRef<HTMLTextAreaElement>(null);
  const binding = useRef<{ body: string; tokens: readonly ChatBinding[] }>({
    body: '',
    tokens: [],
  });
  if (binding.current.body !== box.text)
    binding.current = {
      body: box.text,
      tokens: props.seedMentions(box.text, box.mentions, props.people),
    };
  const select = (text: string, tokens: readonly ChatBinding[]): void => {
    binding.current = { body: text, tokens };
    box.setMentions([...new Set(tokens.map((token) => token.id))]);
  };
  const change = (text: string, at: number): void => {
    select(text, props.translateMentions(box.text, text, binding.current.tokens, names, at));
    box.setText(text);
  };
  const focus = (at: number): void => {
    input.current?.focus();
    requestAnimationFrame(() => input.current?.setSelectionRange(at, at));
  };
  const send = (): void => {
    const text = box.text.trim();
    if (text === '') return;
    const tokens = props.translateMentions(box.text, text, binding.current.tokens, names);
    box.send(text, [...new Set(tokens.map((token) => token.id))]);
    binding.current = { body: '', tokens: [] };
    input.current?.focus();
  };
  const take = (entry: Unsent): void => {
    if (box.text !== '') return;
    box.take(entry);
    focus(entry.body.length);
  };
  return { box, input, binding, select, change, focus, send, take };
}

function choicesFor(
  kind: string | null | undefined,
  query: string,
  people: readonly Teammate[],
  tasks: readonly ChatHit[],
) {
  return kind === '@'
    ? people
        .filter((person) => person.name.toLowerCase().includes(query.toLowerCase()))
        .map((person) => ({
          key: person.personId,
          name: person.name,
          token: `@${person.name}`,
          person,
        }))
    : tasks.map((task) => ({
        key: task.key,
        name: `${task.key} ${task.title ?? ''}`,
        token: `#${task.key}`,
        person: null,
      }));
}

export type Words = ReturnType<typeof useChatWords>;
function useChoices(
  props: ChatComposerProps,
  text: string,
  caret: number,
  dismissed: string | null,
) {
  const match = /(?:^|\s)([@#])([^@#\n]{0,40})$/u.exec(text.slice(0, caret));
  const query = match?.[2] ?? '';
  const kind = dismissed === text ? null : match?.[1];
  const tasks = useTaskSuggestions(kind === '#' ? query : null, props.searchTasks);
  const choices = choicesFor(kind, query, props.people, tasks);
  return { choices, query, kind };
}

export function useChatPicker(props: ChatComposerProps, words: Words) {
  const [caret, setCaret] = useState(0);
  const [active, setActive] = useState(0);
  const [dismissed, dismiss] = useState<string | null>(null);
  const id = useId();
  const text = words.box.text;
  const { choices, query, kind } = useChoices(props, text, caret, dismissed);
  const change = (next: string, at: number): void => {
    words.change(next, at);
    setCaret(at);
    setActive(0);
    dismiss(null);
  };
  const choose = (index: number): void => {
    const choice = choices[index];
    if (choice === undefined) return;
    const start = caret - query.length - 1;
    const prefix = text.slice(0, start) + choice.token + ' ';
    const next = prefix + text.slice(caret);
    change(next, prefix.length);
    if (choice.person !== null)
      words.select(next, [
        ...words.binding.current.tokens,
        { id: choice.key, name: choice.person.name, start, end: prefix.length - 1 },
      ]);
    dismiss(next);
    words.focus(prefix.length);
  };
  const insert = (token: string): void => {
    const from = words.input.current?.selectionStart ?? text.length;
    const to = words.input.current?.selectionEnd ?? from;
    const inserted = from > 0 && !/\s/u.test(text[from - 1] ?? '') ? ` ${token}` : token;
    const at = from + inserted.length;
    change(text.slice(0, from) + inserted + text.slice(to), at);
    words.focus(at);
  };
  return {
    id,
    choices,
    kind,
    active,
    setActive,
    choose,
    change,
    insert,
    setCaret,
    dismiss,
    open: kind === '@' || kind === '#',
  };
}

export type Picker = ReturnType<typeof useChatPicker>;
export function onChatKey(
  event: KeyboardEvent<HTMLTextAreaElement>,
  words: Words,
  picker: Picker,
): void {
  if (event.nativeEvent.isComposing) return;
  if (picker.open && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
    event.preventDefault();
    picker.setActive((was) =>
      Math.max(0, Math.min(picker.choices.length - 1, was + (event.key === 'ArrowDown' ? 1 : -1))),
    );
  } else if (picker.open && event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    picker.dismiss(words.box.text);
  } else if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    if (picker.open && picker.choices.length > 0)
      picker.choose(Math.min(picker.active, picker.choices.length - 1));
    else {
      words.send();
      picker.setCaret(0);
    }
  }
}
