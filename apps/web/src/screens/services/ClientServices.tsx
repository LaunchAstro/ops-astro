// SPDX-License-Identifier: AGPL-3.0-only
//
// A CLIENT RECORD'S SERVICES (#2703; CS-7.7, R-CRM-4): the services the client
// takes, by name, as `record.get` lists them, each with Remove
// (`record.unlink`). Add picks one of the business's services the client does
// not take, from `service.list` alone, so another business's service is never
// offered (`record.link`), or makes a new name (`record.create` of type
// service) and links it. Every write is one attempt with its own operation id,
// kept until an answer comes (`contacts/contact-write.ts`); a service made
// whose link's answer was lost is linked on the next press, not made again.
// The record and the business's services read again after each applied write.
// An archived client's services read and offer no control.
//
// The writes go through `send`, the record view's operations client, so
// nothing of this card outlives a business or person switch: the record view
// is keyed on the grant and drops it.

import { useRef, useState, type ReactElement } from 'react';
import type {
  RecordServiceView,
  ServiceListResult,
} from '../../../../../packages/core-wire/src/index.ts';
import type { ReadState } from '../../data/authorised-read.ts';
import { useRead } from '../../data/use-read.ts';
import type { CallResult, OperationsClient } from '../../operations/client.ts';
import { describeFailure } from '../../records/submit.ts';
import { useContactWrite, type ContactSend, type ContactWrite } from '../contacts/contact-write.ts';

/** The business's services as `service.list` answered, or null while it is read. */
export type ServiceCatalogue = CallResult<{ readonly services: readonly RecordServiceView[] }>;

/** `service.list` for the grant, kept on screen while it is read again. */
export function useServiceCatalogue(
  client: OperationsClient,
  grantKey: string,
): { readonly catalogue: ServiceCatalogue | null; readonly reload: () => void } {
  const { state, reload } = useRead<ServiceListResult>({
    grantKey,
    run: async () => await client.read<ServiceListResult>('service.list', {}),
    deps: [client],
  });
  return { catalogue: catalogueOf(state), reload };
}

function catalogueOf(state: ReadState<ServiceListResult>): ServiceCatalogue | null {
  switch (state.outcome) {
    case 'loading':
      return state.previous === null ? null : { ok: true, value: state.previous };
    case 'denied':
      return state.refusal;
    case 'unavailable':
      return { unavailable: true, because: state.because };
    default:
      return { ok: true, value: state.value };
  }
}

interface CardProps {
  readonly clientId: string;
  readonly services: readonly RecordServiceView[];
  readonly catalogue: ServiceCatalogue | null;
  readonly archived: boolean;
  readonly send: ContactSend;
  readonly newOperationId: () => string;
  readonly onChanged: () => void;
}

interface AddProps {
  readonly clientId: string;
  readonly write: ContactWrite;
  readonly onChanged: () => void;
}

/** The id an applied `record.create` answered, if it named one. */
function madeId(answer: unknown): string | null {
  const detail = (answer as { readonly detail?: Readonly<Record<string, unknown>> } | null)?.detail;
  const id = detail?.['recordId'];
  return typeof id === 'string' ? id : null;
}

/** One of the business's services the client does not take, chosen, then linked. */
function PickService(props: AddProps & { readonly offered: readonly RecordServiceView[] }) {
  const [picked, setPicked] = useState('');
  if (props.offered.length === 0) {
    return <p className="card__sub">The client takes every service the business has.</p>;
  }
  return (
    <div className="form__actions">
      <label htmlFor="service-pick">Add a service</label>
      <select
        className="tf"
        id="service-pick"
        value={picked}
        disabled={props.write.busy}
        onChange={(event) => {
          setPicked(event.target.value);
        }}
      >
        <option value="">Choose a service</option>
        {props.offered.map((service) => (
          <option key={service.recordId} value={service.recordId}>
            {service.name}
          </option>
        ))}
      </select>
      <button
        className="btn btn--secondary btn--sm"
        type="button"
        data-service-add
        disabled={props.write.busy || picked === ''}
        onClick={() => {
          const body = { recordId: props.clientId, serviceRecordId: picked };
          props.write.send('record.link', body, () => {
            setPicked('');
            props.onChanged();
          });
        }}
      >
        Add service
      </button>
    </div>
  );
}

/** A new name: made once, then linked; a made one whose link was lost is only linked. */
function MakeService(props: AddProps): ReactElement {
  const [name, setName] = useState('');
  const made = useRef(new Map<string, string>());
  const link = (typed: string, serviceRecordId: string): void => {
    props.write.send('record.link', { recordId: props.clientId, serviceRecordId }, () => {
      made.current.delete(typed);
      setName('');
      props.onChanged();
    });
  };
  const make = (): void => {
    const typed = name.trim();
    const known = made.current.get(typed);
    if (known !== undefined) {
      link(typed, known);
      return;
    }
    props.write.send('record.create', { type: 'service', fields: { name: typed } }, (answer) => {
      const id = madeId(answer);
      if (id === null) {
        props.onChanged();
        return;
      }
      made.current.set(typed, id);
      link(typed, id);
    });
  };
  return (
    <div className="form__actions">
      <label htmlFor="service-new">New service</label>
      <input
        className="tf"
        id="service-new"
        value={name}
        disabled={props.write.busy}
        onChange={(event) => {
          setName(event.target.value);
        }}
      />
      <button
        className="btn btn--secondary btn--sm"
        type="button"
        data-service-make
        disabled={props.write.busy || name.trim() === ''}
        onClick={make}
      >
        Make and add
      </button>
    </div>
  );
}

/** Pick from the business's services, once read, or make a new one. */
function AddArea(props: AddProps & Pick<CardProps, 'services' | 'catalogue'>): ReactElement {
  const { catalogue } = props;
  const taken = new Set(props.services.map((service) => service.recordId));
  let pick: ReactElement;
  if (catalogue === null) {
    pick = <p className="card__sub">Reading the business’s services…</p>;
  } else if ('ok' in catalogue) {
    const offered = catalogue.value.services.filter((service) => !taken.has(service.recordId));
    pick = <PickService {...props} offered={offered} />;
  } else {
    pick = <p className="card__sub">{describeFailure(catalogue)}</p>;
  }
  return (
    <>
      {pick}
      <MakeService clientId={props.clientId} write={props.write} onChanged={props.onChanged} />
    </>
  );
}

export function ClientServices(props: CardProps): ReactElement {
  const write = useContactWrite(props.send, props.newOperationId);
  return (
    <section className="clbook__services" aria-label="Services" data-client-services>
      <h3 className="card__title">Services</h3>
      {props.services.length === 0 ? <p className="card__sub">No services yet.</p> : null}
      <ul className="clbook__list">
        {props.services.map((service) => (
          <li className="clbook__item" key={service.recordId} data-service={service.recordId}>
            <span className="clbook__row">{service.name}</span>
            {props.archived ? null : (
              <button
                className="btn btn--text btn--sm"
                type="button"
                data-service-remove
                disabled={write.busy}
                onClick={() => {
                  const body = { recordId: props.clientId, serviceRecordId: service.recordId };
                  write.send('record.unlink', body, props.onChanged);
                }}
              >
                Remove
              </button>
            )}
          </li>
        ))}
      </ul>
      {write.because === null ? null : (
        <p className="card__sub" role="alert">
          {write.because}
        </p>
      )}
      {props.archived ? null : (
        <AddArea
          clientId={props.clientId}
          services={props.services}
          catalogue={props.catalogue}
          write={write}
          onChanged={props.onChanged}
        />
      )}
    </section>
  );
}
