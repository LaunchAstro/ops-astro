// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// C35 (#2105), from review round 1 of #2158: a changed run of text never splits an emoji's
// surrogate pair; a pin answered after the person moved on to another spot leaves the newer
// unsent pin alone; a change of person draws neither the last person's read nor their words.
// A delayed answer settles the draft only while it is still the pin sent: changed words on
// the same spot, or the same words on another spot, stay together for their own send.
import { act } from 'react';
import { afterEach, expect, it } from 'vitest';
import { changedText } from '../../packages/core-connectors/src/site/captures.ts';
import { ReviewWorkspaceScreen } from '../../apps/web/src/screens/review/ReviewWorkspace.tsx';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { SCREENS } from '../../apps/web/src/screen-registry.tsx';
import { REVIEW, REVIEW_ID, pictureOf } from '../visual/made-up-review.ts';
import { mount, unmountAll, json } from './perspective-support.tsx';
import { tick } from './task-page-stub.tsx';
afterEach(unmountAll);

function clientWith(
  pin: () => Promise<Response> = () => Promise.resolve(json({ recordId: 'c1', revision: 1 })),
) {
  return new OperationsClient({
    origin: '',
    businessKey: 'alpha',
    signedIn: true,
    fetch: async (url, init) => {
      const path = String(url);
      const body = JSON.parse(String(init?.body ?? '{}'));
      if (path.endsWith('/review/read')) return json(REVIEW);
      if (path.endsWith('/review/picture')) return json(pictureOf(body.pictureId));
      if (path.endsWith('/review/pin_comment')) return await pin();
      throw new Error(`Unexpected ${path}`);
    },
  });
}

it('a text difference keeps an emoji whole', () => {
  expect(changedText('Offer 😀 today', 'Offer 😁 today')).toStrictEqual({
    at: 6,
    removed: '😀',
    added: '😁',
  });
});

it('an earlier pin answer cannot discard a later unsent pin', async () => {
  let answer!: (response: Response) => void;
  const pending = new Promise<Response>((resolve) => {
    answer = resolve;
  });
  const client = clientWith(async () => await pending);
  const view = await mount(
    <ReviewWorkspaceScreen client={client} grantKey="alpha:member" reviewId={REVIEW_ID} />,
  );
  await tick();
  await tick();
  async function mark(width: number) {
    const picture = view.find(`[data-capture-picture="${width}"][aria-label^="Under review"]`);
    if (picture === null) throw new Error('No picture');
    picture.getBoundingClientRect = () => new DOMRect(0, 0, width, width === 1480 ? 900 : 1200);
    await act(() => {
      picture.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 100, clientY: 100 }));
    });
  }
  await mark(1480);
  await view.type('textarea', 'First pin');
  await view.click('form button[type="submit"]');
  await view.click('form button[type="button"]');
  await mark(390);
  await view.type('textarea', 'Keep my next unsent pin');
  expect((view.find('textarea') as HTMLTextAreaElement).value).toBe('Keep my next unsent pin');
  await act(() => {
    answer(json({ recordId: 'c1', revision: 1 }));
  });
  await tick();
  await tick();
  expect((view.find('textarea') as HTMLTextAreaElement | null)?.value).toBe(
    'Keep my next unsent pin',
  );
});

it('a new person gets neither the previous read nor the unsent pin', async () => {
  const client = clientWith();
  const context = {
    client,
    grantKey: 'alpha:ava',
    params: { review: REVIEW_ID },
    notice: null,
    storage: null,
    navigate: () => {},
  };
  const view = await mount(SCREENS['agency:review-workspace'](context));
  await tick();
  await tick();
  expect(view.text()).toContain('Say e-bikes');
  const picture = view.find('[data-capture-picture="1480"][aria-label^="Under review"]');
  if (picture === null) throw new Error('No picture');
  picture.getBoundingClientRect = () => new DOMRect(0, 0, 1480, 900);
  await act(() => {
    picture.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 100, clientY: 100 }));
  });
  await view.type('textarea', 'Private unsent words from ava');
  const denied = new OperationsClient({
    origin: '',
    businessKey: 'alpha',
    signedIn: true,
    fetch: () =>
      Promise.resolve(json({ refused: true, code: 'NOT_FOUND', names: [], fixes: [] }, 403)),
  });
  await view.render(
    SCREENS['agency:review-workspace']({ ...context, client: denied, grantKey: 'alpha:dee' }),
  );
  expect(view.text()).not.toContain('Say e-bikes');
  expect(view.text()).not.toContain('Private unsent words from ava');
  expect(view.find('textarea')).toBeNull();
  await tick();
  expect(view.host.innerHTML).toContain('data-refusal="NOT_FOUND"');
  expect(view.text()).not.toContain('Say e-bikes');
});

/** A client whose pin requests are kept and answered one at a time, by hand. */
function heldClient() {
  const sent: Record<string, unknown>[] = [];
  const answers: ((response: Response) => void)[] = [];
  const counted = { reads: 0 };
  const client = new OperationsClient({
    origin: '',
    businessKey: 'alpha',
    signedIn: true,
    fetch: async (url, init) => {
      const path = String(url);
      const body = JSON.parse(String(init?.body ?? '{}'));
      if (path.endsWith('/review/read')) {
        counted.reads += 1;
        return json(REVIEW);
      }
      if (path.endsWith('/review/picture')) return json(pictureOf(body.pictureId));
      if (path.endsWith('/review/pin_comment')) {
        sent.push(body);
        return await new Promise<Response>((resolve) => {
          answers.push(resolve);
        });
      }
      throw new Error(`Unexpected ${path}`);
    },
  });
  return { client, sent, answers, counted };
}

/** The workspace over a held client, with its marked outline and draft read back. */
async function heldWorkspace() {
  const { client, sent, answers, counted } = heldClient();
  const view = await mount(
    <ReviewWorkspaceScreen client={client} grantKey="alpha:member" reviewId={REVIEW_ID} />,
  );
  await tick();
  await tick();
  const picture = (width: number) => {
    const found = view.find(`[data-capture-picture="${width}"][aria-label^="Under review"]`);
    if (found === null) throw new Error('No picture');
    found.getBoundingClientRect = () => new DOMRect(0, 0, width, width === 1480 ? 900 : 1200);
    return found;
  };
  const mark = async (width: number, x: number, y: number) => {
    const target = picture(width);
    await act(() => {
      target.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: x, clientY: y }));
    });
  };
  const outline = (width: number) => {
    const rect = picture(width).querySelector('[data-pin-marked] rect');
    return rect === null ? null : `${rect.getAttribute('x')},${rect.getAttribute('y')}`;
  };
  const draft = () => (view.find('textarea') as HTMLTextAreaElement | null)?.value ?? null;
  const answer = async (response: Response) => {
    await act(() => {
      answers.shift()?.(response);
    });
    await tick();
    await tick();
  };
  return { view, sent, mark, outline, draft, answer, reads: () => counted.reads };
}

const PINNED = () => json({ recordId: 'c1', revision: 1 });
const selectorOf = (request: Record<string, unknown> | undefined) =>
  (request?.['selector'] as readonly { readonly value: string }[] | undefined)?.[0]?.value;

for (const width of [390, 1480]) {
  it(`a delayed pin answer at ${String(width)} keeps a changed draft on the same spot`, async () => {
    const page = await heldWorkspace();
    await page.mark(width, 100, 100);
    const spot = page.outline(width);
    await page.view.type('textarea', 'First words');
    await page.view.click('form button[type="submit"]');
    await page.view.type('textarea', 'Second words');
    const readsBefore = page.reads();

    await page.answer(PINNED());

    expect(page.reads()).toBeGreaterThan(readsBefore);
    expect(page.sent).toHaveLength(1);
    expect(page.outline(width)).toBe(spot);
    expect(page.draft()).toBe('Second words');

    await page.view.click('form button[type="submit"]');
    expect(page.sent).toHaveLength(2);
    const [first, second] = page.sent;
    expect(second).toMatchObject({ width, body: 'Second words', audience: 'internal' });
    expect(second?.['revisionId']).toBe(REVIEW.review.after?.revisionId);
    expect(selectorOf(second)).toBe(selectorOf(first));
    expect(second?.['operationId']).not.toBe(first?.['operationId']);

    // A lost answer: the unchanged retry keeps its attempt id.
    await page.answer(json({}, 503));
    expect(page.draft()).toBe('Second words');
    await page.view.click('form button[type="submit"]');
    expect(page.sent[2]?.['operationId']).toBe(second?.['operationId']);

    // Its answer settles the draft once: words and spot go together.
    await page.answer(PINNED());
    expect(page.draft()).toBeNull();
    expect(page.outline(width)).toBeNull();
  });

  it(`a delayed pin answer at ${String(width)} keeps the same words moved to another spot`, async () => {
    const page = await heldWorkspace();
    await page.mark(width, 100, 100);
    const firstSpot = page.outline(width);
    await page.view.type('textarea', 'Same words');
    await page.view.click('form button[type="submit"]');
    await page.mark(width, 300, 400);
    const secondSpot = page.outline(width);
    expect(secondSpot).not.toBe(firstSpot);

    await page.answer(PINNED());

    expect(page.sent).toHaveLength(1);
    expect(page.outline(width)).toBe(secondSpot);
    expect(page.draft()).toBe('Same words');

    await page.view.click('form button[type="submit"]');
    const [first, second] = page.sent;
    expect(second).toMatchObject({ width, body: 'Same words' });
    expect(second?.['revisionId']).toBe(first?.['revisionId']);
    expect(selectorOf(second)).not.toBe(selectorOf(first));
    expect(second?.['operationId']).not.toBe(first?.['operationId']);

    await page.answer(PINNED());
    expect(page.draft()).toBeNull();
    expect(page.outline(width)).toBeNull();
  });
}
