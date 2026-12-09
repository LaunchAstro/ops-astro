// SPDX-License-Identifier: AGPL-3.0-only
//
// The app strip names a client from the words of its address. The questionnaire's address
// names its client by id, which is no name: the strip shows none rather than the id's digits.

import { expect, it } from 'vitest';
import { stripClient } from '../../apps/web/src/route-views.tsx';

it('names no client in the strip for an address that holds a client id', () => {
  expect(stripClient('5b2e4c1a-0d3f-4e8a-9b7c-2f1e6d4a8c90')).toBeNull();
  expect(stripClient('5B2E4C1A-0D3F-4E8A-9B7C-2F1E6D4A8C90')).toBeNull();
});

it('still names a client from the words of its address', () => {
  expect(stripClient('acme-dental')).toEqual({ mark: 'A', name: 'Acme Dental' });
});
