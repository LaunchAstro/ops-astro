# Client access to onboarding pages

Design for [#2742](https://github.com/LaunchAstro/ops-astro/issues/2742).
This document prepares implementation. It does not implement, verify or
activate client access. Client logins remain off in production.

## Scope and prerequisites

A client login reaches its own Brand voice questionnaire, References,
Website onboarding and Scaling Roadmap results. The owner's 10 December
scope correction excludes voice system and review pages, their four
`voice_review.*` commands, mid-review revocation and the verdict race.

Implementation waits for the website screens in #2972, References screens
in #2978, upload backend in #2994 and read/removal backend in #2736 to land.
The removal command cannot enter the typed external write list before
#2736 declares it. The command contract ruling and design fix check must
also be recorded before implementation. No stacked implementation or
temporary omission of a required References operation is planned.

## Routing and client menu

Declare these admitted route IDs once beside the portal manifest:

- `portal:brand-voice`
- `portal:brand-voice-references`
- `portal:website`
- `portal:brand-voice-roadmap`

The route judge and client menu consume that declaration. `clientFrameAt`
admits a private page only when its exact route is listed and its client
matches `session.portal.client.id`. A null client admits no private page.
Every other private or unknown address gets the existing shared refusal
before a screen mounts or reads records. Keep the existing public-page
exceptions and brand-voice landing.

Add the menu within `client-frame.tsx`, reusing its navigation and modified
click behaviour and constructing addresses through `pathTo`. Draw the
session's client name, the four pages, current-page state and Sign out.
Keep agency hooks out of this frame and teammate previews read only. No
new grant, permission key, migration or session shape is needed.

## External commands and discovery

Preserve the seven existing external writes: `task.comment`, `session.end`,
`inbox.seen`, `preference.save`, `preference.dismiss_tip`,
`questionnaire.answer` and `questionnaire.submit`. Preserve
`client.set_ai_permission` once #2982 lands.

Add exactly the References writes the admitted pages send. The upload
backend declares `reference.upload_start`, `reference.upload_parts`,
`reference.upload_complete` and `reference.annotate`. The screen needs
`upload_parts` for every upload. Add `reference.remove` only after its
backend lands. Inspect #2736's final declarations: `reference.sign_read`
enters this list only if declared a write; a read stays outside it. The
orchestrator's contract ruling must settle this difference from the
original ticket list before implementation.

`EXTERNAL_WRITES` also feeds `reads/capabilities.ts`, the non-member
permission preview in `reads/people.ts`, and `core-wire/src/catalogue.ts`.
The list permits a command to reach its authority check; it grants no
client access. The existing questionnaire grants remain scoped to the
client. Capability and preview assertions must retain that scope;
catalogue command discovery must agree with the external write list.
Website answers use the existing questionnaire commands with their form
operand.

## Revocation and race proof

Reuse the two-connection setup in
`tests/records/client-references-world.ts` after its parent lands. Add
revoke against upload completion in both lock orders, and replay after
revocation, through the real API as an external party. Do not repeat the
parent's already-covered grant races. Exercise the newly admitted command
path and prove that the next request after revocation ends the session
without completing, replaying or signing anything.

Use the parent command locks and authority checks after waits. If these
fail, report the parent defect before changing shared session code. A
signed URL issued before revocation keeps its original expiry; revocation
must prevent a new signature or renewal. No session-server rewrite is
part of this design.

## Acceptance evidence to build

- Real client portal sessions in two businesses follow References and
  Roadmap links from the Brand voice welcome page and every client-menu
  link. The screens mount and the website answer and submit persist.
- Walk every portal manifest row. Admit only each login's four own pages;
  refuse the other business's client, a wrong client in the same business,
  a missing or null client, and unrelated portal, agency and unknown
  addresses without screen reads. Teammate fixtures with `portal: null`
  cannot stand in for these client sessions.
- Enumerate the full external write list. Every other write is refused
  before its handler with no effect. Extend
  `tests/access/c39-c-authority.test.ts` and
  `tests/commands/preference-write-client-user-discovery.test.ts` for
  command discovery and permission scope. Preview retains the same
  client-scoped questionnaire keys, with no wider authority.
- Foreign client, reference and uploader identifiers return no foreign
  names, counts, bytes or changes through the real API. Cover another
  person at the same client as well as client and business boundaries.
- Prove both upload-completion race orders, post-revocation replay and
  refusal to re-sign a previously issued file link.
- Capture the client menu at 1480, 900 and 390 pixels in light and dark,
  including current-page state, keyboard and modified clicks, Sign out,
  absence of agency controls and absence of overflow.

Update the former one-page expectations in
`tests/web/mp-2-1-isolation.test.tsx` and
`tests/web/client-login-lands-refusals.test.tsx`. Register each database
suite. Implementation requires targeted tests, security review, independent
code review, director read and the test-copy trial at the final revision.
None of that implementation evidence is claimed by this design commit.
