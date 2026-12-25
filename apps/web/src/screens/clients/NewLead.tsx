// SPDX-License-Identifier: AGPL-3.0-only
import { createContext, useContext, useState, type FormEvent, type ReactElement } from 'react';
import { Button } from '@launchastro/ui';
import type { OperationsClient } from '../../operations/client.ts';
import { useCreateClient } from './add-client.tsx';

export const ReloadLeads = createContext<(() => void) | null>(null);

/**
 * The new lead being typed and its create, held by the filter row, which stays mounted while
 * another tab shows: the form is only drawn from it (#3815).
 */
export function useNewLead(client: OperationsClient) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  return { open, setOpen, name, setName, ...useCreateClient(client) };
}

export function NewLead(props: {
  readonly lead: ReturnType<typeof useNewLead>;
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
        autoFocus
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
