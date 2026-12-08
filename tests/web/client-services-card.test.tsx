// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
/* eslint-disable max-lines-per-function -- one suite on one stand-in, its cases in order */
//
// #2703: a client record's services card (CS-7.7, R-CRM-4). It lists the
// client's services by name, as `record.get` answers them, each with Remove
// (`record.unlink`). Add picks one of the business's services the client does
// not take, from `service.list` alone, so another business's service is never
// offered (`record.link`), and a pick the latest list no longer offers adds
// nothing; or makes a new one by name (`record.create` of type service), then
// links it. A lost answer keeps its operation id, so pressing
// again replays rather than writing twice; a made service whose link was lost
// is linked, not made again. A refusal shows in the server's words. An
// archived client's services read and offer no control. Every name is made up.

import { afterEach, describe, expect, it } from 'vitest';
import type { ComponentProps, ReactElement } from 'react';
import {
  ClientServices,
  useServiceWrites,
} from '../../apps/web/src/screens/services/ClientServices.tsx';
import type { ServiceCatalogue } from '../../apps/web/src/screens/services/service-catalogue.ts';
import type { ContactSend } from '../../apps/web/src/screens/contacts/contact-write.ts';
import type { CallResult } from '../../apps/web/src/operations/client.ts';
import { mount, type Mounted } from '../surfaces/mount.tsx';
import { CLIENT, newOperationId, server } from './client-contacts-world.tsx';

const SEO = '00000000-0000-4000-8000-0000000005e0';
const ADS = '00000000-0000-4000-8000-0000000005e1';
const HOSTING = '00000000-0000-4000-8000-0000000005e2';
const MADE = '00000000-0000-4000-8000-0000000005e3';

const TAKEN = [
  { recordId: ADS, name: 'Ads' },
  { recordId: SEO, name: 'SEO' },
];
const CATALOGUE: ServiceCatalogue = {
  ok: true,
  value: { services: [...TAKEN, { recordId: HOSTING, name: 'Hosting' }] },
};

/** The card with its writes held as the record view holds them. */
function Card(
  props: Omit<ComponentProps<typeof ClientServices>, 'writes'> & { readonly send: ContactSend },
): ReactElement {
  const { send, ...card } = props;
  const writes = useServiceWrites(send, newOperationId);
  return <ClientServices {...card} writes={writes} />;
}

const live: Mounted[] = [];
afterEach(async () => {
  for (const view of live.splice(0)) {
    // eslint-disable-next-line no-await-in-loop -- one act() scope at a time
    await view.unmount();
  }
});

async function show(
  answers: CallResult<unknown>[] = [],
  options: { readonly archived?: boolean; readonly catalogue?: ServiceCatalogue | null } = {},
) {
  const stand = server(answers);
  let changed = 0;
  const view = await mount(
    <Card
      clientId={CLIENT}
      services={TAKEN}
      catalogue={options.catalogue === undefined ? CATALOGUE : options.catalogue}
      archived={options.archived ?? false}
      send={stand.send}
      onChanged={() => (changed += 1)}
    />,
  );
  live.push(view);
  return { view, sent: stand.sent, changed: () => changed };
}

const addDisabled = (view: Mounted): boolean | undefined =>
  (view.find('[data-service-add]') as HTMLButtonElement | null)?.disabled;

const made = (recordId: string): CallResult<unknown> => ({
  ok: true,
  value: { ok: true, detail: { recordId, type: 'service' } },
});

describe("a client record's services card", () => {
  it('lists the services record.get answers, by name, each with Remove sending record.unlink', async () => {
    const { view, sent, changed } = await show();
    const rows = view.all('[data-service]').map((row) => (row as HTMLElement).dataset['service']);
    expect(rows).toEqual([ADS, SEO]);
    expect(view.find(`[data-service="${SEO}"]`)?.textContent).toContain('SEO');
    await view.click(`[data-service="${SEO}"] [data-service-remove]`);
    expect(sent.map(({ name, body }) => [name, body])).toEqual([
      ['record.unlink', { recordId: CLIENT, serviceRecordId: SEO }],
    ]);
    expect(changed()).toBe(1);
  });

  it("Add offers only the business's services the client does not take, and links the one picked", async () => {
    const { view, sent, changed } = await show();
    const offered = view
      .all('#service-pick option')
      .map((option) => (option as HTMLOptionElement).value)
      .filter((value) => value !== '');
    expect(offered).toEqual([HOSTING]);
    await view.choose('#service-pick', HOSTING);
    await view.click('[data-service-add]');
    expect(sent.map(({ name, body }) => [name, body])).toEqual([
      ['record.link', { recordId: CLIENT, serviceRecordId: HOSTING }],
    ]);
    expect(changed()).toBe(1);
  });

  it('a new name is made with record.create of type service, then linked to the client', async () => {
    const { view, sent, changed } = await show([made(MADE)]);
    await view.type('#service-new', '  Websites ');
    await view.click('[data-service-make]');
    expect(sent.map(({ name, body }) => [name, body])).toEqual([
      ['record.create', { type: 'service', fields: { name: 'Websites' } }],
      ['record.link', { recordId: CLIENT, serviceRecordId: MADE }],
    ]);
    // Read again once made, and again once linked.
    expect(changed()).toBe(2);
  });

  it('a lost answer keeps its operation id, and a made service whose link was lost is not made again', async () => {
    const lost: CallResult<unknown> = { unavailable: true, because: 'The connection dropped.' };
    const { view, sent, changed } = await show([lost, made(MADE), lost]);
    await view.choose('#service-pick', HOSTING);
    await view.click('[data-service-add]');
    expect(view.text()).toContain('The connection dropped.');
    await view.type('#service-new', 'Websites');
    await view.click('[data-service-make]');
    await view.click('[data-service-make]');
    await view.click('[data-service-add]');
    expect(sent.map(({ name }) => name)).toEqual([
      'record.link',
      'record.create',
      'record.link',
      'record.link',
      'record.link',
    ]);
    expect(sent[3]?.operationId).toBe(sent[2]?.operationId);
    expect(sent[3]?.body).toEqual({ recordId: CLIENT, serviceRecordId: MADE });
    expect(sent[4]?.operationId).toBe(sent[0]?.operationId);
    // The make, the made service's link, and the picked one's.
    expect(changed()).toBe(3);
  });

  it('a refusal shows in the server words and links nothing', async () => {
    const refused: CallResult<unknown> = {
      refused: true,
      code: 'SCOPE_NOT_GRANTED',
      names: [],
      fixes: ['no live grant covers it', 'ask a holder who may delegate'],
    };
    const { view, sent, changed } = await show([refused]);
    await view.type('#service-new', 'Websites');
    await view.click('[data-service-make]');
    expect(view.find('[data-client-services] [role="alert"]')?.textContent).toContain(
      'no live grant covers it',
    );
    expect(sent.map(({ name }) => name)).toEqual(['record.create']);
    expect(changed()).toBe(0);
  });

  it('a pick the latest list no longer offers, or a refused list, adds nothing', async () => {
    const stand = server([]);
    const card = (catalogue: ServiceCatalogue) => (
      <Card
        clientId={CLIENT}
        services={TAKEN}
        catalogue={catalogue}
        archived={false}
        send={stand.send}
        onChanged={() => null}
      />
    );
    const view = await mount(card(CATALOGUE));
    live.push(view);
    await view.choose('#service-pick', HOSTING);
    await view.render(card({ ok: true, value: { services: TAKEN } }));
    expect(view.find('#service-pick')).toBeNull();
    expect(addDisabled(view)).toBe(true);
    await view.click('[data-service-add]');
    await view.render(card(CATALOGUE));
    await view.choose('#service-pick', HOSTING);
    await view.render(
      card({
        refused: true,
        code: 'SCOPE_NOT_GRANTED',
        names: [],
        fixes: ['no live grant covers it'],
      }),
    );
    expect(view.text()).toContain('no live grant covers it');
    expect(addDisabled(view)).toBe(true);
    await view.click('[data-service-add]');
    expect(stand.sent).toEqual([]);
  });

  it("an archived client's services read and offer no control", async () => {
    const { view } = await show([], { archived: true });
    expect(view.all('[data-service]')).toHaveLength(2);
    for (const control of [
      '[data-service-remove]',
      '#service-pick',
      '[data-service-add]',
      '#service-new',
      '[data-service-make]',
    ]) {
      expect(view.all(control), control).toHaveLength(0);
    }
  });

  it("the business's services unread or refused offer no pick, and say why", async () => {
    const { view } = await show([], {
      catalogue: { unavailable: true, because: 'The services could not be read.' },
    });
    expect(view.find('#service-pick')).toBeNull();
    expect(view.text()).toContain('The services could not be read.');
    const waiting = await show([], { catalogue: null });
    expect(waiting.view.find('#service-pick')).toBeNull();
  });
});
