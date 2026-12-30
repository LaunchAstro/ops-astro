// SPDX-License-Identifier: AGPL-3.0-only
import { createContext, useContext, useState, type FormEvent, type ReactElement } from 'react';
import { Button } from '@launchastro/ui';
import type { OperationsClient } from '../../operations/client.ts';
import { useCreateClient } from './add-client.tsx';

export const ReloadLeads = createContext<(() => void) | null>(null);

/**
 * The new lead being typed and its create, held above the board's read (`LeadsBoard.tsx`), so
 * another tab (#3815) or a failed read (#4196) takes the form away and never its words. The form
 * is only drawn from it, so nothing is sent while the read has failed.
 */
export function useNewLead(client: OperationsClient) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  return { open, setOpen, name, setName, ...useCreateClient(client) };
}

export type HeldLead = ReturnType<typeof useNewLead>;

/** The form drawn again by a background read leaves the caret of whoever is typing elsewhere. */
const focusUnlessTyping = (field: HTMLInputElement | null): void => {
  if (document.activeElement?.closest('input, textarea, select, [contenteditable]')) return;
  field?.focus();
};

export function NewLead(props: {
  readonly lead: HeldLead;
  readonly onCreated: (clientId: string) => void;
}): ReactElement {
  const { open, setOpen, name, setName, busy, locked, because, create } = props.lead;
  const reload = useContext(ReloadLeads);
  if (!open) return <Button onClick={() => setOpen(true)}>New lead</Button>;

  const wanted = name.trim();
  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (!wanted || locked) return;
    const form = event.currentTarget;
    create({ name: wanted, lifecycle: 'Lead' }, ({ recordId }) => {
      reload?.();
      setName('');
      setOpen(false);
      if (form.isConnected && !form.closest('[hidden]')) props.onCreated(recordId);
    });
  };
  return (
    <form className="leads__new" onSubmit={submit}>
      <input
        className="tf"
        ref={focusUnlessTyping}
        aria-label="New lead's name"
        placeholder="New lead's name"
        maxLength={200}
        disabled={busy}
        value={name}
        onChange={(event) => setName(event.target.value)}
      />
      <Button type="submit" disabled={locked || !wanted}>
        {busy ? 'Creating…' : 'Create lead'}
      </Button>
      <Button variant="text" disabled={busy} onClick={() => setOpen(false)}>
        Cancel
      </Button>
      {because === null ? null : (
        <p className="field__error" role="alert">
          {because}
        </p>
      )}
    </form>
  );
}
