// SPDX-License-Identifier: AGPL-3.0-only
//
// Add client on the Clients panel (C32): the typed name through
// `client.create`, one attempt per name until it is answered (moved whole
// from `Clients.tsx` for its line cap, #2642).

import { useEffect, useRef, useState, type FormEvent, type ReactElement } from 'react';
import { isUnavailable, type OperationsClient } from '../../operations/client.ts';
import { useCommand } from '../../records/use-command.ts';

interface AddClientProps {
  readonly client: OperationsClient;
  readonly onAdded: () => void;
  readonly onCreated?: (clientId: string) => void;
  readonly submitLabel?: string;
}

/** The typed name through `client.create`, one attempt per name until it is answered. */
function useAddClient(props: AddClientProps) {
  const [name, setName] = useState('');
  const { busy, because, run } = useCommand();
  // Each typed name's attempt id, kept until that attempt is answered.
  // A Map, so a name like `constructor` never finds an inherited value.
  const held = useRef(new Map<string, string>());
  const current = useRef(true);
  useEffect(() => {
    current.current = true;
    return () => {
      current.current = false;
    };
  }, []);
  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const wanted = name.trim();
    if (wanted === '' || busy) return;
    const operationId = held.current.get(wanted) ?? props.client.newOperationId();
    held.current.set(wanted, operationId);
    run(
      async () => {
        const answer = await props.client.mutate(
          'client.create',
          { name: wanted },
          { operationId },
        );
        if (!isUnavailable(answer)) held.current.delete(wanted);
        return answer;
      },
      (settlement) => {
        if (settlement.kind !== 'ok') return;
        // A closed form still refreshes its board; a retired read ignores reload.
        props.onAdded();
        if (!current.current) return;
        // Only the name it sent: one typed while it was out stays.
        setName((now) => (now.trim() === wanted ? '' : now));
        const clientId = settlement.value.detail?.['clientId'];
        if (typeof clientId === 'string') props.onCreated?.(clientId);
      },
    );
  };
  return { name, setName, busy, because, submit };
}

/** Add client: a name and the button; a refusal is quoted in the server's words. */
export function AddClient(props: AddClientProps): ReactElement {
  const { name, setName, busy, because, submit } = useAddClient(props);
  return (
    <form className="clbook__add" data-client-add onSubmit={submit}>
      <input
        className="tf"
        type="text"
        aria-label="New client's name"
        placeholder="New client's name"
        value={name}
        onChange={(event) => {
          setName(event.target.value);
        }}
      />
      <button className="btn btn--secondary btn--sm" type="submit" disabled={busy}>
        {props.submitLabel ?? 'Add client'}
      </button>
      {because === null ? null : (
        <p className="field__error" role="alert">
          {because}
        </p>
      )}
    </form>
  );
}
