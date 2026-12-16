// SPDX-License-Identifier: AGPL-3.0-only
import { useRef, type FormEvent, type ReactElement } from 'react';
import { Button } from '@launchastro/ui';
import type { CommandOutcome, OperationsClient } from '../../operations/client.ts';
import { useCommand } from '../../records/use-command.ts';

interface AddClientProps {
  readonly client: OperationsClient;
  readonly onAdded: () => void;
  readonly onCreated?: (clientId: string) => void;
  readonly submitLabel?: string;
}

/** Each form keeps an unanswered attempt per trimmed name. */
export function useCreateClient(client: OperationsClient) {
  const { busy, locked, because, run } = useCommand();
  const held = useRef(new Map<string, string>());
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
        const operationId = held.current.get(body.name) ?? client.newOperationId();
        held.current.set(body.name, operationId);
        return client.mutate('client.create', body, { operationId });
      },
      (settlement) => {
        pending.current = false;
        if (settlement.kind !== 'unknown') held.current.delete(body.name);
        if (settlement.kind === 'ok') onCreated(settlement.value);
      },
    );
  };
  return { busy, locked, because, create };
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
