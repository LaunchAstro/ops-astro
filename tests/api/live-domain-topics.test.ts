// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { topicsOf } from '../../apps/api/live.ts';

const id = '11111111-1111-4111-8111-111111111111';

describe('live read domain topics', () => {
  it('parses read domains beside existing task and board topics', () => {
    const domains = ['docs', 'clients', `client:${id}`, `questionnaire:${id}`, 'services'];
    const answer = topicsOf(['board', `task:${id}`, ...domains]);
    expect(answer).toMatchObject({ board: true, domains });
    expect(answer?.watches).toEqual([{ label: `task:${id}`, taskId: id }]);
  });

  it('refuses unknown domains, malformed scopes, duplicates and excess pages', () => {
    for (const topics of [
      ['all'],
      ['docs:anything'],
      ['client:not-a-uuid'],
      [`questionnaire:${id}:extra`],
      ['docs', 'docs'],
      Array.from({ length: 33 }, (_, n) => `task:${String(n).padStart(8, '0')}${id.slice(8)}`),
    ])
      expect(topicsOf(topics)).toBeUndefined();
  });
});
