// SPDX-License-Identifier: AGPL-3.0-only
//
// Agency pages, and the installation's legal page, kept apart from `routes.ts` so it stays under its line cap;
// `ROUTES` spreads them in place and checks them as it checks its own.

export const PAGE_ROUTES = {
  'agency:chat': {
    namespace: 'agency',
    path: '/chat',
    title: 'Chat',
    surface: 'none',
    authenticated: true,
  },
  // The installation's own legal documents (#1999 D5): the same three, read
  // from the business that operates this installation, at an address that
  // names no business. The sign-in page links these.
  'agency:installation-legal': {
    namespace: 'agency',
    path: '/legal/:document/',
    title: 'Legal',
    surface: 'none',
    authenticated: false,
  },
  // The business's Docs (#2493): the folder tree and one page, read-only until editing lands.
  'agency:docs': {
    namespace: 'agency',
    path: '/docs/',
    title: 'Docs',
    surface: 'none',
    authenticated: true,
  },
  'agency:maps': {
    namespace: 'agency',
    path: '/tasks/maps/',
    title: 'Maps',
    surface: 'none',
    authenticated: true,
  },
  // The Executive page: section 005, what our agents cost us, reads for real
  // and 001 to 004 stand in. The manifest's Dashboard section already lists
  // this address, so it adds no rail door.
  'agency:executive': {
    namespace: 'agency',
    path: '/dashboard/executive/',
    title: 'Executive',
    surface: 'none',
    authenticated: true,
  },
  // The Clients section's Forms tab (#4206): the forms a website shows by a snippet, and one of
  // them by `?form=`.
  'agency:forms': {
    namespace: 'agency',
    path: '/clients/forms/',
    title: 'Forms',
    surface: 'none',
    authenticated: true,
  },
  // The Clients section's Leads tab: the same client board read, narrowed to
  // leads. It once sat at `/clients/#leads`, which still lands here.
  'agency:leads': {
    namespace: 'agency',
    path: '/clients/leads/',
    title: 'Leads',
    surface: 'none',
    authenticated: true,
  },
  // One client's onboarding in phases (#4201), the client in the address's
  // query; no manifest page, so no rail entry.
  'agency:onboarding': {
    namespace: 'agency',
    path: '/onboarding/',
    title: 'Onboarding',
    surface: 'none',
    authenticated: true,
  },
  // An invitation's one-time link (C39-T, C39-C): the token is in the fragment,
  // so the address the registry matches is the page alone, with no sign-in.
  'agency:enrol': {
    namespace: 'agency',
    path: '/enrol/',
    title: 'Accept your invitation',
    surface: 'none',
    authenticated: false,
  },
  'agency:forgot-password': {
    namespace: 'agency',
    path: '/forgot-password/',
    title: 'Forgot password',
    surface: 'none',
    authenticated: false,
  },
  // An invited login's first-password link: the token is in the fragment, so
  // the address the registry matches is the page alone, with no sign-in.
  'agency:password': {
    namespace: 'agency',
    path: '/password/',
    title: 'Set your password',
    surface: 'none',
    authenticated: false,
  },
  // The Review workspace (C35, #2105): one review, under the projects' Reviews page. The
  // manifest's row keeps it out of the rail; the Projects section is lit for it.
  'agency:review-workspace': {
    namespace: 'agency',
    path: '/tasks/reviews/:review',
    title: 'Review workspace',
    surface: 'none',
    authenticated: true,
  },
  // A client's brand voice questionnaire, in the client's own face. The address names the
  // client by its id; a person holding no grant on that client is refused before it draws.
  'portal:brand-voice': {
    namespace: 'portal',
    path: '/portal/:client/brand-voice/',
    title: 'Brand voice',
    surface: 'none',
    authenticated: true,
  },
  // The client's Scaling Roadmap results, from section five of the same questionnaire.
  'portal:brand-voice-roadmap': {
    namespace: 'portal',
    path: '/portal/:client/brand-voice/roadmap/',
    title: 'Scaling Roadmap',
    surface: 'none',
    authenticated: true,
  },
  'portal:brand-voice-references': {
    namespace: 'portal',
    path: '/portal/:client/brand-voice/references/',
    title: 'References',
    surface: 'none',
    authenticated: true,
  },
  'portal:website': {
    namespace: 'portal',
    path: '/portal/:client/website/',
    title: 'Your website',
    surface: 'none',
    authenticated: true,
  },
  // The client's published voice pack, read only (#4207).
  'portal:voice-pack': {
    namespace: 'portal',
    path: '/portal/:client/voice/',
    title: 'Your voice',
    surface: 'none',
    authenticated: true,
  },
} as const;
