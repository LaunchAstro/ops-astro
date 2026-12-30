// SPDX-License-Identifier: AGPL-3.0-only
//
// Clients ▸ Forms (#4206): the forms made in the app for a website, and one of them at
// `/clients/forms/?form=<id>`. Both reads are `settings:read` on the business. The controls show
// only to a holder of `settings:manage`, and anybody else is told why; the server asks it again on
// every write. What is typed and not saved is held here, above both, so the list and a failed read
// lose nothing. Everything is keyed to one business and sign-in.

import { useState, type ReactElement } from 'react';
import { Button, Empty, TextField } from '@launchastro/ui';
import type {
  CapabilitiesResult,
  FormListResult,
  FormSummary,
} from '../../../../../packages/core-wire/src/index.ts';
import type { ReadState } from '../../data/authorised-read.ts';
import { useRead } from '../../data/use-read.ts';
import type { OperationsClient } from '../../operations/client.ts';
import { pathTo } from '../../routes.ts';
import { RecordState } from '../../views/record-state.tsx';
import type { Typed } from './form-draft.ts';
import { STATE_WORDS } from './form-words.ts';
import { useFormWrite, type FormSend } from './form-write.ts';
import { OneForm } from './OneForm.tsx';

export interface FormsProps {
  readonly client: OperationsClient;
  readonly grantKey: string;
  readonly navigate: (address: string) => void;
  readonly address?: string | undefined;
}

const formAt = (formId: string): string =>
  `${pathTo('agency:forms')}?form=${encodeURIComponent(formId)}`;

const formNamedIn = (address: string | undefined): string | null =>
  new URLSearchParams(address?.split('#')[0]?.split('?')[1]).get('form') || null;

export function FormsScreen(props: FormsProps): ReactElement {
  return <FormsFor key={`${props.client.businessKey}\u0000${props.grantKey}`} {...props} />;
}

const mayManage = (state: ReadState<CapabilitiesResult>): boolean | null =>
  state.outcome === 'loading'
    ? null
    : state.outcome === 'ready' &&
      state.value.grants.some(
        (grant) => grant.collection === 'settings' && grant.action === 'manage',
      );

function FormsFor(props: FormsProps): ReactElement {
  const { client, grantKey, navigate } = props;
  const [typed, setTyped] = useState<Readonly<Record<string, Typed | undefined>>>({});
  const send = useFormWrite(client, grantKey);
  const capabilities = useRead<CapabilitiesResult>({
    grantKey,
    run: () => client.read<CapabilitiesResult>('session.capabilities', {}),
    deps: [client],
  });
  const manage = mayManage(capabilities.state);
  const formId = formNamedIn(props.address);
  return (
    <section className="forms" aria-label="Forms">
      {manage === false ? (
        <p className="forms__note" role="note" data-forms-note="read-only">
          You can look at the forms. Changing one needs the right to manage the business’s settings,
          which an owner or administrator holds.
        </p>
      ) : null}
      {formId === null ? (
        <FormList
          client={client}
          grantKey={grantKey}
          navigate={navigate}
          send={send}
          manage={manage === true}
        />
      ) : (
        <OneForm
          key={formId}
          client={client}
          grantKey={grantKey}
          formId={formId}
          send={send}
          manage={manage === true}
          typed={typed[formId]}
          setTyped={(next) => {
            setTyped((all) => ({ ...all, [formId]: next(all[formId]) }));
          }}
          onBack={() => {
            navigate(pathTo('agency:forms'));
          }}
        />
      )}
    </section>
  );
}

interface ListProps extends Pick<FormsProps, 'client' | 'grantKey' | 'navigate'> {
  readonly send: FormSend;
  readonly manage: boolean;
}

function FormList(props: ListProps): ReactElement {
  const { client, grantKey, navigate } = props;
  const list = useRead<FormListResult>({
    grantKey,
    run: () => client.read<FormListResult>('form.list', {}),
    deps: [client],
    isEmpty: (value) => value.forms.length === 0,
  });
  const open = (formId: string): void => {
    navigate(formAt(formId));
  };
  return (
    <>
      {props.manage ? <NewForm send={props.send} onMade={open} /> : null}
      <RecordState
        state={list.state}
        subject="forms"
        onRetry={list.reload}
        keep
        empty={
          <Empty
            title="No forms yet."
            description="A form you make here can be shown on any website you name, and its answers come into Leads."
          />
        }
      >
        {(value) => <FormRows forms={value.forms} onOpen={open} />}
      </RecordState>
    </>
  );
}

const DAY = new Intl.DateTimeFormat('en-AU', { dateStyle: 'medium', timeStyle: 'short' });

function FormRows(props: {
  readonly forms: readonly FormSummary[];
  readonly onOpen: (formId: string) => void;
}): ReactElement {
  return (
    <ul className="forms__list" data-forms="list">
      {props.forms.map((form) => (
        <li key={form.id} className="forms__row" data-form={form.id}>
          <button
            type="button"
            className="forms__open"
            onClick={() => {
              props.onOpen(form.id);
            }}
          >
            {form.name}
          </button>
          <span className="forms__state">
            {STATE_WORDS[form.state]}
            {form.state === 'published' && form.unpublished ? ', with changes not published' : ''}
          </span>
          <span className="forms__fact">
            {form.websites.length === 0 ? 'On no website yet' : form.websites.join(', ')}
          </span>
          <span className="forms__fact">
            {form.lastEnquiryAt === null
              ? 'No enquiry yet'
              : `Last enquiry ${DAY.format(new Date(form.lastEnquiryAt))}`}
          </span>
        </li>
      ))}
    </ul>
  );
}

function NewForm(props: {
  readonly send: FormSend;
  readonly onMade: (formId: string) => void;
}): ReactElement {
  const [name, setName] = useState('');
  const [words, setWords] = useState<string>();
  const [busy, setBusy] = useState(false);
  const make = async (): Promise<void> => {
    setBusy(true);
    const answer = await props.send('create', 'form.create', { name });
    if (answer.kind === 'left') return;
    setBusy(false);
    if (answer.kind === 'refused') setWords(answer.problem.words);
    else props.onMade(String(answer.detail['formId']));
  };
  return (
    <form
      className="forms__new"
      data-forms="new"
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy) void make();
      }}
    >
      <TextField
        label="Name of the new form"
        value={name}
        maxLength={120}
        error={words}
        hint="For your team. Visitors don’t see it."
        onChange={(value) => {
          setName(value);
          setWords(undefined);
        }}
      />
      <Button
        type="submit"
        variant="primary"
        disabled={name.trim() === ''}
        busy={busy ? 'Making…' : undefined}
      >
        New form
      </Button>
    </form>
  );
}
