// SPDX-License-Identifier: AGPL-3.0-only
import { useState } from 'react';
import type { TeamMessage } from '../state/team.ts';
import { Dialog } from './ChatDialog.tsx';

// MP-1-2's one named emoji allowance (DECISIONS 50bb): these six, in this file only.
const CHOICES = [
  ['👍', 'Thumbs up'],
  ['❤️', 'Heart'],
  ['😂', 'Laugh'],
  ['🎉', 'Celebrate'],
  ['👀', 'Eyes'],
  ['🚀', 'Rocket'],
] as const;
export type ReactToMessage = (id: string, emoji: string, present: boolean) => void;

export function AddReaction(props: {
  readonly message: TeamMessage;
  readonly onReact: ReactToMessage;
  readonly pending: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className="ibtn"
        aria-label="Add reaction"
        title="Add reaction"
        disabled={props.pending}
        onClick={() => setOpen(true)}
      >
        👍
      </button>
      {open ? (
        <Dialog title="Add reaction" onClose={() => setOpen(false)}>
          <div className="chat-reactions" aria-label="Choose a reaction">
            {CHOICES.map(([emoji, label]) => (
              <button
                type="button"
                className="btn btn--secondary btn--sm"
                key={emoji}
                aria-label={label}
                disabled={props.pending}
                onClick={() => {
                  props.onReact(props.message.id, emoji, true);
                  setOpen(false);
                }}
              >
                {emoji} {label}
              </button>
            ))}
          </div>
        </Dialog>
      ) : null}
    </>
  );
}

type ReactionMode =
  | { readonly readOnly: true }
  | {
      readonly readOnly?: false;
      readonly onReact?: ReactToMessage | undefined;
      readonly pending: boolean;
    };

export function ReactionCounts(props: { readonly message: TeamMessage } & ReactionMode) {
  return (
    <div className="chat-reactions" aria-label="Reactions">
      {(props.message.reactions ?? []).map(({ emoji, count, mine }) => {
        const name = CHOICES.find(([symbol]) => symbol === emoji)?.[1] ?? emoji;
        const label = `${name}: ${count}`;
        const text = `${emoji} ${count}`;
        if (props.readOnly) {
          return (
            <span key={emoji} className="chip" role="img" aria-label={label}>
              {text}
            </span>
          );
        }
        return (
          <button
            key={emoji}
            type="button"
            className="chip"
            aria-pressed={mine}
            disabled={props.pending || props.onReact === undefined}
            aria-label={label}
            onClick={() => props.onReact?.(props.message.id, emoji, !mine)}
          >
            {text}
          </button>
        );
      })}
    </div>
  );
}
