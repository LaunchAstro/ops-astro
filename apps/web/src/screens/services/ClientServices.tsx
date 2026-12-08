// SPDX-License-Identifier: AGPL-3.0-only
//
// A CLIENT RECORD'S SERVICES (#2703; CS-7.7, R-CRM-4): the services the client
// takes, by name, as `record.get` lists them, each with Remove
// (`record.unlink`). Add picks one of the business's services the client does
// not take, from the latest `service.list` alone, so another business's
// service is never offered or sent (`record.link`), or makes a new name
// (`record.create` of type service) and links it. Every write is one attempt with its own operation id,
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

/**
 * What Add offers: the business's services, as the latest `service.list`
 * answered, that the client does not take; none while that list is unread or
 * refused.
 */
function offeredOf(
  catalogue: ServiceCatalogue | null,
  taken: readonly RecordServiceView[],
): readonly RecordServiceView[] {
  if (catalogue === null || !('ok' in catalogue)) return [];
  const takes = new Set(taken.map((service) => service.recordId));
  return catalogue.value.services.filter((service) => !takes.has(service.recordId));
}

/** The pick's box: the services offered, or why there are none. */
function PickBox(props: {
  readonly catalogue: ServiceCatalogue | null;
  readonly offered: readonly RecordServiceView[];
  readonly picked: string;
  readonly busy: boolean;
  readonly onPick: (id: string) => void;
}): ReactElement {
  const { catalogue, offered } = props;
  if (catalogue === null) return <p className="card__sub">Reading the business’s services…</p>;
  if (!('ok' in catalogue)) return <p className="card__sub">{describeFailure(catalogue)}</p>;
  if (offered.length === 0) {
    return <p className="card__sub">The client takes every service the business has.</p>;
  }
  return (
    <select
      className="tf"
      id="service-pick"
      value={props.picked}
      disabled={props.busy}
      onChange={(event) => {
        props.onPick(event.target.value);
      }}
    >
      <option value="">Choose a service</option>
      {offered.map((service) => (
        <option key={service.recordId} value={service.recordId}>
          {service.name}
        </option>
      ))}
    </select>
  );
}

/**
 * Add's writes: a picked service linked, only while the latest list still
 * offers it; or a new name made once and linked, the record and the list read
 * again once it is made; a made one whose link's answer was lost is only
 * linked on the next press.
 */
function useAdd(props: AddProps, offered: readonly RecordServiceView[]) {
  const { write } = props;
  const [choice, setPicked] = useState('');
  const picked = offered.some((service) => service.recordId === choice) ? choice : '';
  const [name, setName] = useState('');
  const made = useRef(new Map<string, string>());
  const link = (serviceRecordId: string, done: () => void): void => {
    write.send('record.link', { recordId: props.clientId, serviceRecordId }, () => {
      done();
      props.onChanged();
    });
  };
  const addPicked = (): void => {
    if (picked === '') return;
    link(picked, () => {
      setPicked('');
    });
  };
  const make = (): void => {
    const typed = name.trim();
    const linked = (): void => {
      made.current.delete(typed);
      setName('');
    };
    const known = made.current.get(typed);
    if (known !== undefined) {
      link(known, linked);
      return;
    }
    write.send('record.create', { type: 'service', fields: { name: typed } }, (answer) => {
      const id = madeId(answer);
      if (id === null) {
        props.onChanged();
        return;
      }
      made.current.set(typed, id);
      props.onChanged();
      link(id, linked);
    });
  };
  return { picked, setPicked, name, setName, addPicked, make };
}

/** The two boxes: a service to pick, or a new one's name. */
function AddBoxes(
  props: Pick<CardProps, 'catalogue'> & {
    readonly offered: readonly RecordServiceView[];
    readonly add: ReturnType<typeof useAdd>;
    readonly busy: boolean;
  },
): ReactElement {
  const { add } = props;
  return (
    <dl className="tf__grid">
      <div className="tf__row">
        <dt className="tf__k">
          <label htmlFor="service-pick">Add a service</label>
        </dt>
        <dd className="clbook__fact">
          <PickBox
            catalogue={props.catalogue}
            offered={props.offered}
            picked={add.picked}
            busy={props.busy}
            onPick={add.setPicked}
          />
        </dd>
      </div>
      <div className="tf__row">
        <dt className="tf__k">
          <label htmlFor="service-new">Or a new service</label>
        </dt>
        <dd className="clbook__fact">
          <input
            className="tf"
            id="service-new"
            value={add.name}
            disabled={props.busy}
            onChange={(event) => {
              add.setName(event.target.value);
            }}
          />
        </dd>
      </div>
    </dl>
  );
}

/** Pick from the business's services, once read, or make a new one. */
function AddArea(props: AddProps & Pick<CardProps, 'services' | 'catalogue'>): ReactElement {
  const offered = offeredOf(props.catalogue, props.services);
  const add = useAdd(props, offered);
  const { busy } = props.write;
  return (
    <div className="taskform" data-service-new-area>
      <AddBoxes catalogue={props.catalogue} offered={offered} add={add} busy={busy} />
      <div className="form__actions">
        <button
          className="btn btn--secondary btn--sm"
          type="button"
          data-service-add
          disabled={busy || add.picked === ''}
          onClick={add.addPicked}
        >
          Add service
        </button>
        <button
          className="btn btn--secondary btn--sm"
          type="button"
          data-service-make
          disabled={busy || add.name.trim() === ''}
          onClick={add.make}
        >
          Make and add
        </button>
      </div>
    </div>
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
