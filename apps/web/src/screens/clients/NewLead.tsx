// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useRef, useState, type FormEvent, type ReactElement } from 'react';
import { isUnavailable, type OperationsClient } from '../../operations/client.ts';
import { useCommand } from '../../records/use-command.ts';

export function NewLead(props: {
  readonly client: OperationsClient;
  readonly onCreated: (clientId: string) => void;
}): ReactElement {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const held = useRef(new Map<string, string>());
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const { busy, locked, because, run } = useCommand();
  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const wanted = name.trim();
    if (wanted === '' || locked) return;
    const operationId = held.current.get(wanted) ?? props.client.newOperationId();
    held.current.set(wanted, operationId);
    run(
      async () => {
        const answer = await props.client.mutate(
          'client.create',
          { name: wanted, lifecycle: 'Lead' },
          { operationId },
        );
        if (!isUnavailable(answer)) held.current.delete(wanted);
        return answer;
      },
      (settlement) => {
        if (!alive.current || settlement.kind !== 'ok') return;
        setName('');
        setOpen(false);
        props.onCreated(settlement.value.recordId);
      },
    );
  };
  if (!open)
    return (
      <button
        className="btn btn--secondary btn--sm"
        type="button"
        onClick={() => {
          setOpen(true);
        }}
      >
        New lead
      </button>
    );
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
        onChange={(event) => {
          setName(event.target.value);
        }}
      />
      <button
        className="btn btn--secondary btn--sm"
        type="submit"
        disabled={locked || name.trim() === ''}
      >
        {busy ? 'Creating…' : 'Create lead'}
      </button>
      <button
        className="btn btn--text btn--sm"
        type="button"
        disabled={busy}
        onClick={() => {
          setOpen(false);
        }}
      >
        Cancel
      </button>
      {because === null ? null : (
        <p className="field__error" role="alert">
          {because}
        </p>
      )}
    </form>
  );
}
