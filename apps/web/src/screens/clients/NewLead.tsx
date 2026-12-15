// SPDX-License-Identifier: AGPL-3.0-only
import { createContext, useContext, useState, type FormEvent, type ReactElement } from 'react';
import { Button } from '@launchastro/ui';
import type { OperationsClient } from '../../operations/client.ts';
import { useCreateClient } from './add-client.tsx';

export const ReloadLeads = createContext<(() => void) | null>(null);

export function NewLead(props: {
  readonly client: OperationsClient;
  readonly onCreated: (clientId: string) => void;
}): ReactElement {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const reload = useContext(ReloadLeads);
  const { busy, locked, because, create } = useCreateClient(props.client);
  if (!open) return <Button onClick={() => setOpen(true)}>New lead</Button>;

  const wanted = name.trim();
  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (!wanted || locked) return;
    const form = event.currentTarget;
    create({ name: wanted, lifecycle: 'Lead' }, ({ recordId }) => {
      reload?.();
      setName('');
      if (!form.isConnected) return;
      setOpen(false);
      if (!form.closest('[hidden]')) props.onCreated(recordId);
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
