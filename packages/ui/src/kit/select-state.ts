// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';

/** What a select's keys and menu read: its options, its value and how a choice is reported. */
interface Choices {
  readonly options: readonly {
    readonly value: string;
    readonly label: string;
    readonly disabled?: boolean | undefined;
  }[];
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly disabled?: boolean | undefined;
  readonly defaultOpen?: boolean | undefined;
}

/** Follow the option by value. Its last position is the fallback if it disappears. */
function useActiveOption({ options, value }: Choices, open: boolean) {
  const [active, setActive] = useState({ selected: value, value, index: 0 });
  const reset = (): void => setActive({ selected: value, value, index: 0 });
  const move = (index: number): void => {
    const option = options[index];
    if (option) setActive({ selected: value, value: option.value, index });
  };

  if (!open) return { at: -1, move, reset };
  const found = options.findIndex((option) => option.value === active.value);
  const at = found < 0 ? Math.min(active.index, options.length - 1) : found;
  if (active.selected !== value) reset();
  else if (found >= 0 && found !== active.index) move(found);
  else if (found < 0 && active.value !== value) move(at);
  return { at, move, reset };
}

/**
 * A select's open state, its active option and its keys: arrows open and walk, Enter and Space
 * choose, Escape closes the menu and goes no further. Opening starts at the current value; a
 * disabled select draws no menu.
 */
// eslint-disable-next-line max-lines-per-function -- one controller owns keyboard navigation, focus and dismissal together.
export function useSelect(props: Choices): {
  readonly open: boolean;
  readonly toggle: () => void;
  readonly active: number;
  readonly trigger: RefObject<HTMLButtonElement | null>;
  readonly choose: (index: number) => void;
  readonly onKey: (event: KeyboardEvent) => void;
} {
  const [open, setOpen] = useState(props.defaultOpen === true);
  const { at, move, reset } = useActiveOption(props, open);
  const trigger = useRef<HTMLButtonElement>(null);
  const typed = useRef({ text: '', at: 0 });
  useEffect(() => {
    if (!open) return;
    const dismiss = (event: PointerEvent): void => {
      if (event.target instanceof Node && !trigger.current?.parentElement?.contains(event.target))
        setOpen(false);
    };
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, [open]);
  const shown = open && props.disabled !== true;
  const openAtValue = (): void => {
    reset();
    setOpen(true);
  };
  const close = (): void => {
    setOpen(false);
    trigger.current?.focus();
  };
  const choose = (index: number): void => {
    const option = props.options[index];
    if (option !== undefined && option.disabled !== true) props.onChange(option.value);
    close();
  };
  const enabledAt = (from: number, direction: 1 | -1): number => {
    for (let index = from; index >= 0 && index < props.options.length; index += direction) {
      if (props.options[index]?.disabled !== true) return index;
    }
    return at;
  };
  const onKey = (event: KeyboardEvent): void => {
    const last = props.options.length - 1;
    if (event.key === 'Escape' && shown) {
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      // Walk from the option drawn active, so a list that shrank while open
      // never walks from an option it no longer has.
      if (shown) move(event.key === 'ArrowDown' ? enabledAt(at + 1, 1) : enabledAt(at - 1, -1));
      else openAtValue();
    } else if ((event.key === 'Home' || event.key === 'End') && shown) {
      event.preventDefault();
      move(event.key === 'Home' ? enabledAt(0, 1) : enabledAt(last, -1));
    } else if ((event.key === 'Enter' || event.key === ' ') && shown) {
      event.preventDefault();
      choose(at);
    } else if ((event.key === 'Enter' || event.key === ' ') && !shown) {
      event.preventDefault();
      openAtValue();
    } else if (event.key === 'Tab') {
      setOpen(false);
    } else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      const now = Date.now();
      const text =
        (now - typed.current.at > 700 ? '' : typed.current.text) + event.key.toLowerCase();
      typed.current = { text, at: now };
      const found = props.options.findIndex(
        (option) => option.disabled !== true && option.label.toLowerCase().startsWith(text),
      );
      if (found >= 0) {
        move(found);
        setOpen(true);
      }
    }
  };
  const toggle = (): void => {
    if (shown) setOpen(false);
    else openAtValue();
  };
  return { open: shown, toggle, active: at, trigger, choose, onKey };
}
