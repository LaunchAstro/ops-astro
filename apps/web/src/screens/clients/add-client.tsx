// SPDX-License-Identifier: AGPL-3.0-only
import { useRef, useState, type FormEvent, type ReactElement } from 'react';
import { Button } from '@launchastro/ui';
import type { CommandOutcome, OperationsClient } from '../../operations/client.ts';
import { useCommand } from '../../records/use-command.ts';
import { isUndecided, MAY_BE_THERE } from '../../records/undecided.ts';

interface AddClientProps {
  readonly client: OperationsClient;
  readonly onAdded: () => void;
  readonly onCreated?: (clientId: string) => void;
  readonly submitLabel?: string;
}

/**
 * Each form keeps an unanswered attempt per trimmed name, through a refusal
 * that says nothing of it too (`records/undecided.ts`).
 */
export function useCreateClient(client: OperationsClient) {
  const { busy, locked, because, run } = useCommand();
  const held = useRef(new Map<string, { readonly id: string; readonly lost: boolean }>());
  const [doubt, setDoubt] = useState(false);
  // A second submit can arrive before React disables the button.
  const pending = useRef(false);
  const create = (
    body: { readonly name: string; readonly lifecycle?: 'Lead' },
    onCreated: (value: CommandOutcome) => void,
  ): void => {
    if (pending.current) return;
    run(
      () => {
        pending.current = true;
        const attempt = held.current.get(body.name) ?? { id: client.newOperationId(), lost: false };
        held.current.set(body.name, attempt);
        setDoubt(false);
        return client.mutate('client.create', body, { operationId: attempt.id });
      },
      (settlement) => {
        pending.current = false;
        const attempt = held.current.get(body.name);
        if (settlement.kind === 'unknown') {
          if (attempt !== undefined) held.current.set(body.name, { ...attempt, lost: true });
        } else if (settlement.kind !== 'ok' && isUndecided(settlement.refusal)) {
          setDoubt(attempt?.lost === true);
        } else held.current.delete(body.name);
        if (settlement.kind === 'ok') onCreated(settlement.value);
      },
    );
  };
  const said = because !== null && doubt ? `${because} ${MAY_BE_THERE}` : because;
  return { busy, locked, because: said, create };
}

export function AddClient(props: AddClientProps): ReactElement {
  const name = useRef<HTMLInputElement>(null);
  const revision = useRef(0);
  const { busy, because, create } = useCreateClient(props.client);
  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const raw = name.current?.value;
    const wanted = raw?.trim();
    if (!wanted) return;
    const submittedRevision = revision.current;
    create({ name: wanted }, ({ detail }) => {
      // A closed form still refreshes its board. A retired read ignores reload.
      props.onAdded();
      const field = name.current;
      if (field === null || revision.current !== submittedRevision || field.value !== raw) return;
      field.value = '';
      const clientId = detail?.['clientId'];
      if (typeof clientId === 'string' && !field.closest('[hidden]')) props.onCreated?.(clientId);
    });
  };
  return (
    <form className="clbook__add" data-client-add onSubmit={submit}>
      <input
        className="tf"
        type="text"
        aria-label="New client's name"
        placeholder="New client's name"
        ref={name}
        onInput={() => {
          revision.current += 1;
        }}
      />
      <Button type="submit" disabled={busy}>
        {props.submitLabel ?? 'Add client'}
      </Button>
      {because === null ? null : (
        <p className="field__error" role="alert">
          {because}
        </p>
      )}
    </form>
  );
}
