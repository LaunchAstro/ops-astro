// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
//
// A client who turned AI on themselves has two providers stored. Settings ▸
// Access's privacy card sends both back when staff change something else, so
// the server does not read the save as model use switched on again. Changing
// the provider, or switching model use on, still asks for the written request.

import { afterEach, describe, expect, it } from 'vitest';
import type { AccessReadResult } from '../../packages/core-wire/src/index.ts';
import { choose } from './access-screen-world.tsx';
import { FIRST_REQUEST, privacyCard, save, type Body } from './c60-privacy-client-switch-steps.tsx';
import type { Mounted } from './mount.tsx';

const BOTH = { clientId: 'c-both', name: 'Both Dental' };
const ONE = { clientId: 'c-one', name: 'One Physio' };
const NONE = { clientId: 'c-none', name: 'None Optical' };
const SETTINGS = { handlesHealth: false, noAgentEdits: false };

const RESULT = {
  ok: true,
  team: [],
  clients: [],
  agents: [],
  clientRecords: [BOTH, ONE, NONE],
  clientPrivacy: [
    {
      clientId: BOTH.clientId,
      modelEgress: true,
      providers: ['claude', 'chatgpt'],
      ...SETTINGS,
    },
    { clientId: ONE.clientId, modelEgress: true, providers: ['chatgpt'], ...SETTINGS },
    { clientId: NONE.clientId, modelEgress: false, providers: [], ...SETTINGS },
  ],
} as unknown as AccessReadResult;

const toggle = (id: string): string => `[data-privacy-setting="${id}"] button[role="switch"]`;

let page: Mounted | undefined;
afterEach(async () => {
  await page?.unmount();
  page = undefined;
});

/** The card with `client` chosen, and each save it hands over. */
async function cardFor(client: { readonly name: string }) {
  const saved: Body[] = [];
  const card = await privacyCard(RESULT, (body) => saved.push(body));
  page = card;
  await choose(card, 'privacy-client', client.name);
  return { card, saved };
}

const asks = (card: Mounted): readonly boolean[] =>
  Object.keys(FIRST_REQUEST).map((key) => card.find(`[data-field="${key}"] input`) !== null);

const ASKED = [true, true, true];
const NOT_ASKED = [false, false, false];

describe('the privacy card and the providers a client has stored', () => {
  it.each([
    ['edits', 'noAgentEdits'],
    ['health', 'handlesHealth'],
  ])('changing only %s sends both providers back and no request', async (id, field) => {
    const { card, saved } = await cardFor(BOTH);
    await card.click(toggle(id));
    expect(asks(card)).toStrictEqual(NOT_ASKED);
    await save(card);
    expect(saved).toStrictEqual([
      {
        clientId: BOTH.clientId,
        modelEgress: true,
        providers: ['claude', 'chatgpt'],
        ...SETTINGS,
        [field]: true,
      },
    ]);
  });

  it('names both providers, and choosing one of them asks for the written request', async () => {
    const { card, saved } = await cardFor(BOTH);
    expect(card.find('[data-field="provider"]')?.textContent).toContain('Claude and ChatGPT');
    await choose(card, 'provider', 'Claude');
    expect(asks(card)).toStrictEqual(ASKED);
    await save(card);
    expect(saved[0]?.['providers']).toStrictEqual(['claude']);
  });

  it('a client with one provider keeps it, and changing it asks', async () => {
    const { card, saved } = await cardFor(ONE);
    await card.click(toggle('edits'));
    expect(asks(card)).toStrictEqual(NOT_ASKED);
    await save(card);
    expect(saved[0]?.['providers']).toStrictEqual(['chatgpt']);
    await choose(card, 'provider', 'Claude');
    expect(asks(card)).toStrictEqual(ASKED);
  });

  it('switching model use on asks, with one provider sent', async () => {
    const { card, saved } = await cardFor(NONE);
    await card.click(toggle('model'));
    expect(asks(card)).toStrictEqual(ASKED);
    await save(card);
    expect(saved[0]?.['providers']).toStrictEqual(['claude']);
  });
});
