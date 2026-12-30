// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
/* eslint-disable max-lines-per-function -- one suite on one stand-in, its cases in order */
//
// A client's tags on its record: the tags `record.get` lists, as chips whose
// × removes one (`record.unlink`), and one type-ahead box. Mount reads the
// business's client tags (`client_tag.list`), never the task tags
// (`tag.list`); typing filters them whatever the case and sends nothing; an
// existing tag goes on by its id (`record.link`), and "Add" sends a name the
// business does not hold (`record.create` of type `client_tag`). A refusal
// shows in the server's words. An archived client's tags read and offer no
// control. The server side is tests/records/client-tags-*.test.ts. Every
// name is made up.

import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { ClientTags, clientTagRows } from '../../apps/web/src/screens/tags/ClientTags.tsx';
import { json, mount, press, typeInto, unmountAll } from './perspective-support.tsx';
import { tick } from './task-page-stub.tsx';

afterEach(unmountAll);

const CLIENT = '00000000-0000-4000-8000-00000000c11e';
const DENTAL = '00000000-0000-4000-8000-0000000007a1';
const NONPROFIT = '00000000-0000-4000-8000-0000000007a2';
const RETAIL = '00000000-0000-4000-8000-0000000007a3';
const INPUT = '#client-tag-input';

const BUSINESS = [
  { recordId: DENTAL, name: 'Dental', revision: 1 },
  { recordId: NONPROFIT, name: 'Nonprofit', revision: 1 },
  { recordId: RETAIL, name: 'Retail', revision: 1 },
];
const CARRIED = [{ recordId: DENTAL, name: 'Dental' }];

interface Sent {
  readonly to: string;
  readonly body: Readonly<Record<string, unknown>>;
}

/** A server answering the business's client tags, recording every other call by its path. */
function serving(refuse = false, canManage = true) {
  const sent: Sent[] = [];
  const asked: string[] = [];
  const fetch = ((url: string | URL, init?: RequestInit) => {
    const where = String(url);
    const to = where.slice(where.search(/\/[a-z_]+\/[a-z_]+$/u));
    asked.push(to);
    if (to === '/client_tag/list')
      return Promise.resolve(json({ ok: true, tags: BUSINESS, canManage }));
    const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as Sent['body'];
    sent.push({ to, body });
    if (refuse) {
      return Promise.resolve(
        json(
          {
            refused: true,
            code: 'CLIENT_NO_AGENT_EDITS',
            names: ['clientId'],
            fixes: ['This client has no agent edits on: a person changes its tags.'],
          },
          403,
        ),
      );
    }
    return Promise.resolve(json({ recordId: CLIENT, revision: null, detail: {} }));
  }) as unknown as typeof globalThis.fetch;
  const client = new OperationsClient({ origin: '', businessKey: 'alpha', signedIn: true, fetch });
  return { client, sent, asked };
}

async function shown(
  options: {
    readonly archived?: boolean;
    readonly refuse?: boolean;
    readonly canManage?: boolean;
  } = {},
) {
  const server = serving(options.refuse, options.canManage);
  const changes = { count: 0 };
  const view = await mount(
    <ClientTags
      client={server.client}
      clientId={CLIENT}
      tags={CARRIED}
      archived={options.archived ?? false}
      onChanged={() => (changes.count += 1)}
    />,
  );
  return { ...server, view, changes };
}

async function focused(options: { readonly refuse?: boolean; readonly canManage?: boolean } = {}) {
  const shownView = await shown(options);
  const input = shownView.view.host.querySelector<HTMLInputElement>(INPUT);
  if (input === null) throw new Error('no tag box');
  input.focus();
  await tick();
  return { ...shownView, input };
}

type View = Awaited<ReturnType<typeof shown>>['view'];

const rowsOf = (view: View) =>
  view.all('#client-tag-menu [role="option"]').map((row) => row.textContent?.trim());

const withoutId = (body: Readonly<Record<string, unknown>>) =>
  Object.fromEntries(Object.entries(body).filter(([key]) => key !== 'operationId'));

const writes = (sent: readonly Sent[]) => sent.map(({ to, body }) => [to, withoutId(body)]);

describe("a client's tags box", () => {
  it('shows the tags record.get lists as chips, and the × of one sends record.unlink by its id', async () => {
    const { view, sent, changes } = await shown();
    expect(view.all('[data-tag-chip]').map((chip) => chip.textContent)).toEqual(['Dental']);
    await view.click(`[data-tag-chip="${DENTAL}"] .chip__x`);
    await tick();
    expect(writes(sent)).toEqual([['/record/unlink', { recordId: CLIENT, tagRecordId: DENTAL }]]);
    expect(changes.count).toBe(1);
  });

  it('loads client tags on mount, shows unassigned tags on focus and saves nothing on blur', async () => {
    const { view, asked, sent } = await shown();
    expect(asked).toEqual(['/client_tag/list']);
    expect(view.find('#client-tag-menu')).toBeNull();
    const input = view.host.querySelector<HTMLInputElement>(INPUT);
    input?.focus();
    await tick();
    expect(rowsOf(view)).toEqual(['Nonprofit', 'Retail']);
    await typeInto(view, INPUT, 'Hospitality');
    input?.blur();
    await tick();
    expect(view.find('#client-tag-menu')).toBeNull();
    expect(input?.value).toBe('Hospitality');
    expect(asked).toEqual(['/client_tag/list']);
    expect(sent).toEqual([]);
  });

  it('opens its menu under its own box, with the manage list open below it', async () => {
    const sheet = document.createElement('style');
    sheet.textContent = ['2-select', '5-task', '11-clients']
      .map((name) => readFileSync(`packages/ui/src/styles/${name}.css`, 'utf8'))
      .join('\n');
    document.head.append(sheet);
    try {
      const { view, input } = await focused();
      await view.click('[data-manage-client-tags]');
      input.focus();
      await tick();
      const menu = view.find('#client-tag-menu');
      expect(getComputedStyle(menu!).position).toBe('absolute');
      let holder = menu!.parentElement;
      while (holder !== null && getComputedStyle(holder).position === 'static') {
        holder = holder.parentElement;
      }
      // What the menu is placed against holds the box, and never the manage list.
      expect(holder?.contains(input)).toBe(true);
      expect(holder?.querySelector('[aria-label="Manage client tags"]')).toBeNull();
      expect(view.find('[aria-label="Manage client tags"]')).not.toBeNull();
    } finally {
      sheet.remove();
    }
  });

  it('typing filters whatever its case and offers Add only for a name the business does not hold', async () => {
    const { view, sent } = await focused();
    await typeInto(view, INPUT, 'RE');
    expect(rowsOf(view)).toEqual(['Retail', 'Add “RE”']);
    await typeInto(view, INPUT, 'retail');
    expect(rowsOf(view)).toEqual(['Retail']);
    // A tag the client already carries is never offered, nor added again by name.
    await typeInto(view, INPUT, 'dental');
    expect(rowsOf(view)).toEqual([]);
    await press(view, INPUT, 'ArrowDown');
    await press(view, INPUT, 'ArrowUp');
    expect(sent).toEqual([]);
  });

  it('choosing an existing tag adds it by its id with record.link', async () => {
    const { view, sent, changes } = await focused();
    await view.click(`#client-tag-menu [data-client-tag-row="${RETAIL}"]`);
    await tick();
    expect(writes(sent)).toEqual([['/record/link', { recordId: CLIENT, tagRecordId: RETAIL }]]);
    expect(changes.count).toBe(1);
    expect(view.host.querySelector<HTMLInputElement>(INPUT)?.value).toBe('');
  });

  it('Add sends the new name, trimmed, with record.create of type client_tag for this client', async () => {
    const { view, sent, changes } = await focused();
    await typeInto(view, INPUT, '  Hospitality ');
    await press(view, INPUT, 'Enter');
    await tick();
    expect(writes(sent)).toEqual([
      [
        '/record/create',
        { type: 'client_tag', clientRecordId: CLIENT, fields: { name: 'Hospitality' } },
      ],
    ]);
    expect(changes.count).toBe(1);
  });

  it('Enter during composition leaves the marked tag for a later Enter to choose', async () => {
    const { view, input, sent } = await focused();
    await typeInto(view, INPUT, 'i');
    await press(view, INPUT, 'ArrowDown');
    const enter = new KeyboardEvent('keydown', {
      key: 'Enter',
      isComposing: true,
      bubbles: true,
      cancelable: true,
    });
    input.dispatchEvent(enter);
    await tick();
    expect(enter.defaultPrevented).toBe(false);
    expect(sent).toEqual([]);
    expect(view.find('#client-tag-menu [aria-selected="true"]')?.textContent).toBe('Retail');
    await press(view, INPUT, 'Enter');
    await tick();
    expect(writes(sent)).toEqual([['/record/link', { recordId: CLIENT, tagRecordId: RETAIL }]]);
  });

  it('Escape closes only the menu and typing resets the marked row', async () => {
    const { view, sent } = await focused();
    await press(view, INPUT, 'ArrowDown');
    await press(view, INPUT, 'Escape');
    expect(view.find('#client-tag-menu')).toBeNull();
    expect(sent).toEqual([]);
    await typeInto(view, INPUT, 'ret');
    await press(view, INPUT, 'Enter');
    await tick();
    expect(writes(sent)).toEqual([['/record/link', { recordId: CLIENT, tagRecordId: RETAIL }]]);
  });

  it("a refusal shows in the server's words and changes nothing on screen", async () => {
    const { view, changes } = await focused({ refuse: true });
    await view.click(`#client-tag-menu [data-client-tag-row="${NONPROFIT}"]`);
    await tick();
    expect(view.find('[role="alert"]')?.textContent).toContain('no agent edits');
    expect(changes.count).toBe(0);
  });

  it('a scoped picker can choose existing tags but is offered no new name or management controls', async () => {
    const { view, sent } = await focused({ canManage: false });
    await typeInto(view, INPUT, 'New industry');
    expect(rowsOf(view)).toEqual([]);
    await press(view, INPUT, 'Enter');
    expect(sent).toEqual([]);
    expect(view.find('[data-manage-client-tags]')).toBeNull();
    await typeInto(view, INPUT, 'retail');
    await press(view, INPUT, 'Enter');
    expect(writes(sent)).toEqual([['/record/link', { recordId: CLIENT, tagRecordId: RETAIL }]]);
  });

  it('a manager can rename and delete a business tag using its current revision', async () => {
    const { view, sent } = await focused();
    await view.click('[data-manage-client-tags]');
    await typeInto(view, `[data-tag-name="${DENTAL}"]`, 'Dental care');
    await view.click(`[data-tag-rename="${DENTAL}"]`);
    await tick();
    expect(writes(sent)[0]).toEqual([
      '/client_tag/rename',
      { tagRecordId: DENTAL, name: 'Dental care', expectedRevision: 1 },
    ]);
    await view.click(`[data-tag-delete="${RETAIL}"]`);
    expect(writes(sent)).toHaveLength(1);
    expect(view.text()).toContain('every client');
    await view.click('[data-confirm-tag-delete]');
    await tick();
    expect(writes(sent)[1]).toEqual([
      '/client_tag/delete',
      { tagRecordId: RETAIL, expectedRevision: 1 },
    ]);
  });

  it("an archived client's tags read and offer no control", async () => {
    const { view } = await shown({ archived: true });
    expect(view.text()).toContain('Dental');
    expect(view.find('#client-tag-input')).toBeNull();
    expect(view.find('.chip__x')).toBeNull();
  });
});

describe('the rows the box offers', () => {
  it('keeps the business order, leaves out carried tags, and adds no row for an empty box', () => {
    expect(clientTagRows(BUSINESS, CARRIED, '')).toEqual([
      { kind: 'tag', tag: BUSINESS[1] },
      { kind: 'tag', tag: BUSINESS[2] },
    ]);
    expect(clientTagRows([], [], '  New one ')).toEqual([{ kind: 'new', name: 'New one' }]);
  });
});
