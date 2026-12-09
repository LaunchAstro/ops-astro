// SPDX-License-Identifier: AGPL-3.0-only
//
// The refusal register's login rows (#1999 D3, one email one login), split
// out of `register.ts` to keep it under the product file limit.
// `register.ts` spreads them last, after the bin's, so every row before them
// keeps its place.

export const LOGIN_ROWS = [
  // An address another business holds, as a live pending invitation or as the
  // confirmed address of a person with a working login, is not made a login
  // here (`login-address.ts`). One answer whatever the holder's kind, naming
  // no business: which kind it was is another business's to know.
  {
    code: 'LOGIN_HELD_ELSEWHERE',
    status: 409,
    meaning: 'The address already has an Ops Astro account with another business',
    source: '#1999 D3',
  },
  // A client has one live login or invitation at a time (`client-login.ts`);
  // a second waits until the first is ended.
  {
    code: 'CLIENT_LOGIN_TAKEN',
    status: 409,
    meaning: 'The client already has a live login or invitation',
    source: 'C39-C',
  },
] as const;
