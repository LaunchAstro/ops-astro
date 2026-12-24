// SPDX-License-Identifier: AGPL-3.0-only
//
// #2248: on 20 Oct the plan's gpt-6.1-sol answered HTTP 200 with no
// content-type, ten events, and a `response.completed` whose output was
// empty; the words came only in `response.output_item.done`. Custody withheld
// it as malformed. That recorded shape now answers, and every other check
// still holds: a held secret echoed whole in the item is redacted, one spelled
// across its parts withholds it, and another content type or an item outside
// the closed schema is withheld.

import { expect, it } from 'vitest';
import type { Outbound } from '../../packages/core-custody/src/egress-answer.ts';
import { planAnswer, type PlanAnswerLog } from '../../packages/core-custody/src/plan-answer.ts';
import { ACCESS, SECRETS, answered, completed, sse } from './fixtures/plan-answer-world.ts';

const WORDS = 'The hours are fixed.';

/** The output item sol finished with: one assistant message, a text part per `texts`. */
const message = (...texts: string[]): Record<string, unknown> => ({
  id: 'msg_synthetic',
  type: 'message',
  status: 'completed',
  role: 'assistant',
  content: texts.map((text) => ({ type: 'output_text', text, annotations: [] })),
});

/** The recorded stream's ten events, its completed output as given (empty, as recorded). */
function recorded(item: Record<string, unknown>, output: readonly unknown[] = []): string {
  const part = (item['content'] as Record<string, unknown>[])[0];
  const text = String(part?.['text']);
  const response = { ...completed([]), output };
  const at = { output_index: 0, content_index: 0, item_id: 'msg_synthetic' };
  return sse([
    { type: 'response.created', response: { id: 'resp_synthetic', status: 'in_progress' } },
    { type: 'response.in_progress', response: { id: 'resp_synthetic', status: 'in_progress' } },
    { type: 'response.output_item.added', output_index: 0, item: { ...item, content: [] } },
    { type: 'response.content_part.added', ...at, part: { ...part, text: '' } },
    { type: 'response.output_text.delta', ...at, delta: text },
    { type: 'response.metadata', metadata: {} },
    { type: 'response.output_text.done', ...at, text },
    { type: 'response.content_part.done', ...at, part },
    { type: 'response.output_item.done', output_index: 0, item },
    { type: 'response.completed', response },
  ]);
}

/** As egress answers a stream sent with no content-type: no `mediaType` at all. */
const untyped = (body: string): Outbound => ({ ok: true, status: 200, body });

function judged(outcome: Outbound) {
  const log: PlanAnswerLog[] = [];
  return { result: planAnswer(outcome, SECRETS, (kind) => log.push(kind)), log };
}

it('answers the recorded plan stream: no content-type, words only in the finished item', () => {
  const { result, log } = judged(untyped(recorded(message(WORDS))));
  expect(log).toEqual(['plan answer completed']);
  expect(result).toMatchObject({
    ok: true,
    response: { output: [{ type: 'message', content: [{ type: 'output_text', text: WORDS }] }] },
  });
});

it('still withholds a stream sent under another content type', () => {
  const { result, log } = judged(answered(recorded(message(WORDS)), 'text/html'));
  expect(result).toMatchObject({ ok: false, code: 'SUBSCRIPTION_ANSWER_WITHHELD' });
  expect(log).toEqual(['plan answer withheld: malformed']);
});

it('still redacts a held secret the finished item echoes whole', () => {
  const { result, log } = judged(untyped(recorded(message(`echo ${ACCESS} done`))));
  expect(log).toEqual(['plan answer completed']);
  expect(JSON.stringify(result)).toContain('echo [redacted] done');
  expect(JSON.stringify(result)).not.toContain(ACCESS);
});

it('still withholds a finished item that spells a held secret across its parts', () => {
  const pieces = Array.from({ length: Math.ceil(ACCESS.length / 3) }, (_, at) =>
    ACCESS.slice(at * 3, at * 3 + 3),
  );
  const { result, log } = judged(untyped(recorded(message(...pieces))));
  expect(result).toMatchObject({ ok: false, code: 'SUBSCRIPTION_ANSWER_WITHHELD' });
  expect(log).toEqual(['plan answer withheld: secret fragment']);
});

it('still withholds a finished item outside the closed schema', () => {
  const searched = { id: 'ws_1', type: 'web_search_call', status: 'completed' };
  const body = recorded(message(WORDS)).replace(
    JSON.stringify({ type: 'response.output_item.done', output_index: 0, item: message(WORDS) }),
    JSON.stringify({ type: 'response.output_item.done', output_index: 0, item: searched }),
  );
  expect(body).toContain('web_search_call');
  const { log } = judged(untyped(body));
  expect(log).toEqual(['plan answer withheld: malformed']);
});

it('keeps the completed output when the plan sends one', () => {
  const given = completed(['from the completed event'])['output'] as unknown[];
  const { result } = judged(untyped(recorded(message(WORDS), given)));
  expect(result).toMatchObject({
    ok: true,
    response: { output: [{ content: [{ text: 'from the completed event' }] }] },
  });
});
