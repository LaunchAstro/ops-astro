// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { ChatBinding, Teammate, Unsent } from '../state/team.ts';
import { useBox, type Waiting } from './chat-outbox.tsx';

export type { ChatBinding } from '../state/team.ts';
export interface ChatHit {
  readonly key: string;
  readonly title: string | null;
}
interface Draft {
  readonly body: string;
  readonly tokens: readonly ChatBinding[];
  readonly held: Unsent | null;
}

export type ReplyDrafts = Map<string, Draft>;

export interface ChatComposerProps {
  readonly reply?: { readonly rootId: string; readonly drafts: ReplyDrafts } | undefined;
  readonly name: string;
  /** Existing picks can still be checked against this room while names are unavailable. */
  readonly keepsMention?: (token: ChatBinding) => boolean;
  readonly people: readonly Teammate[];
  readonly waiting: Waiting;
  readonly onSend: (body: string, bindings: readonly ChatBinding[], parentId?: string) => void;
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

function recoverMentions(props: ChatComposerProps, entry: Unsent): readonly ChatBinding[] {
  const { body, mentions = [], mentionRanges } = entry;
  const { people } = props;
  if (mentionRanges === undefined) {
    // Older drafts have no offsets. Only one intact occurrence can identify the pick.
    const selected = [...new Set(mentions)];
    return props.seedMentions(body, selected, people).filter(({ id, name, end }) => {
      const sharedName = people.some(
        (other) =>
          other.name === name && other.personId !== id && selected.includes(other.personId),
      );
      return !sharedName && props.seedMentions(body.slice(end), [id], people).length === 0;
    });
  }
  const tokens = mentionRanges.flatMap(({ id, start, end }) => {
    const person = people.find((one) => one.personId === id);
    return person && mentions.includes(id) ? [{ id, name: person.name, start, end }] : [];
  });
  return props.translateMentions(
    body,
    body,
    tokens,
    people.map((one) => one.name),
  );
}

function keepsPick(props: ChatComposerProps, token: ChatBinding) {
  return (
    props.keepsMention?.(token) ??
    props.people.some((person) => person.personId === token.id && person.name === token.name)
  );
}

function useDraft(props: ChatComposerProps) {
  const { reply } = props;
  const draft = reply?.drafts.get(reply.rootId);
  const box = useBox(props.waiting, props.onSend, draft);
  const binding = useRef<{ body: string; tokens: readonly ChatBinding[] }>({
    body: draft?.body ?? '',
    tokens: draft?.tokens ?? [],
  });
  if (binding.current.body !== box.text)
    binding.current = {
      body: box.text,
      tokens: box.held?.body === box.text ? recoverMentions(props, box.held) : [],
    };
  useLayoutEffect(() => {
    const tokens = binding.current.tokens.filter((token) => keepsPick(props, token));
    if (tokens.length !== binding.current.tokens.length)
      binding.current = { body: box.text, tokens };
    if (!reply) return;
    if (box.text === '') reply.drafts.delete(reply.rootId);
    else reply.drafts.set(reply.rootId, { ...binding.current, held: box.held });
  });
  return { box, binding };
}

export function useChatWords(props: ChatComposerProps) {
  const { box, binding } = useDraft(props);
  const names = props.people.map((person) => person.name);
  const input = useRef<HTMLTextAreaElement>(null);
  const select = (text: string, tokens: readonly ChatBinding[]): void => {
    binding.current = { body: text, tokens };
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
    const offset = box.text.length - box.text.trimStart().length;
    const tokens = binding.current.tokens
      .filter((token) => keepsPick(props, token))
      .map(({ id, name, start, end }) => ({
        id,
        name,
        start: start - offset,
        end: end - offset,
      }));
    box.send(text, props.translateMentions(text, text, tokens, names));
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
function useChoices(props: ChatComposerProps, prefix: string, dismissed: boolean) {
  const match = /(?:^|\s)([@#])([^@#\n]{0,40})$/u.exec(prefix);
  const query = match?.[2] ?? '';
  const kind = dismissed ? null : match?.[1];
  const tasks = useTaskSuggestions(kind === '#' ? query : null, props.searchTasks);
  const choices = choicesFor(kind, query, props.people, tasks);

  const token = match?.[0];
  const at = (index: number) => {
    const choice = choices[index];
    return choice ? { token, index, personId: choice.person?.personId } : null;
  };
  const [cursor, setCursor] = useState(() => at(0));
  const previous = cursor?.token === token ? cursor : null;
  const retained =
    previous?.personId === undefined
      ? -1
      : choices.findIndex((choice) => choice.key === previous.personId);
  // If the person left, keep their row or the last remaining row.
  const active = retained >= 0 ? retained : Math.min(previous?.index ?? 0, choices.length - 1);
  const next = at(active);
  if (
    cursor?.token !== next?.token ||
    cursor?.index !== next?.index ||
    cursor?.personId !== next?.personId
  )
    setCursor(next);
  const move = (step: number) => {
    const target = at(active + step);
    if (target) setCursor(target);
  };
  return { choices, query, kind, active, move, open: kind === '@' || kind === '#' };
}

export function useChatPicker(props: ChatComposerProps, words: Words) {
  const [caret, setCaret] = useState(0);
  const [dismissed, dismiss] = useState<string | null>(null);
  const id = useId();
  const text = words.box.text;
  const picker = useChoices(props, text.slice(0, caret), dismissed === text);
  const change = (next: string, at: number): void => {
    words.change(next, at);
    setCaret(at);
    dismiss(null);
  };
  const choose = (index: number): void => {
    const choice = picker.choices[index];
    if (choice === undefined) return;
    const start = caret - picker.query.length - 1;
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
  return { ...picker, id, choose, change, insert, setCaret, dismiss };
}

export type Picker = ReturnType<typeof useChatPicker>;
export function onChatKey(
  event: KeyboardEvent<HTMLTextAreaElement>,
  words: Words,
  picker: Picker,
): void {
  // The Enter that commits an input method's word is the input method's;
  // Safari reports it as key 229 once the composition ended.
  if (event.nativeEvent.isComposing || event.keyCode === 229) return;
  if (picker.open && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
    event.preventDefault();
    picker.move(event.key === 'ArrowDown' ? 1 : -1);
  } else if (picker.open && event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    picker.dismiss(words.box.text);
  } else if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    if (picker.open && picker.active >= 0) picker.choose(picker.active);
    else {
      words.send();
      picker.setCaret(0);
    }
  }
}
