# Independent revision review producer plan

This is the approved design for [#3105](https://github.com/LaunchAstro/ops-astro/issues/3105),
not an implemented capability. The lane stopped during the merge-queue drain
before opening a pull request. Implementation, verification and code review
remain on #3105. The independent verdict foundation in
[#3119](https://github.com/LaunchAstro/ops-astro/pull/3119) must merge first.

## Scope

The first producer serves business-owned plain-text pages. Client-task model
use stays off; [#3148](https://github.com/LaunchAstro/ops-astro/issues/3148)
tracks its separate policy and implementation work.

Every produced verdict begins with this exact stored line:

> Text and structure review; layout and images not reviewed

The operator sees that line with the stored verdict before making a separate
person decision. Images, media and layout changes require an external visual
reviewer. A text-only approval must not unlock self-approval for those changes.

Eligibility is deliberately narrow. Both widths need landed observations for
the current and previous revision. Their element structure must be unchanged
after removing text values. Only inert text markup is admitted, using the
existing bounded HTML parser. Attributes, stylesheets, scripts, media, SVG,
canvas, links and unknown elements refuse preparation. First revisions and
styled pages therefore need an external reviewer. The model cannot classify
its own review as sufficient.

## Proposed workflow

1. An operator uses existing person `review.read` and `task.read` authority to
   preview the complete material and propose a bounded `astra_review` task.
   The person separately approves that proposal.
2. The proposal stores only a versioned producer discriminator, review and
   revision identifiers, the revision digest, picture references and a digest
   of the canonical material. Observation text, HTML and verdict words never
   enter the task payload, where task readers could otherwise see them.
3. A separately enrolled reviewer agent claims only the approved reservation
   on a dedicated `astra_review` delegation. Its actor and delegation must
   differ from the revision author's. An active author lease is contention,
   never permission to steal or end the author's work.
4. A new lease-bound `review.run_input` rebuilds material from current rows.
   It checks the exact revision, material digest and delegating person's live
   `review:read` and `review:write` authority. The final checks include expiry
   after lock waits. Replay reads again under current authority. The operation
   register and audit retain identifiers and digests, not material.
5. The agent sends one existing broker `model.conversation_answer` call.
   `page` and `earlier` are empty; `message` carries the fixed instruction and
   canonical material, classified as outside text. No direct provider call,
   broker policy widening, scheduler or provider identity attestation is added.
6. Strict JSON parsing accepts only the exact revision identifier and digest,
   `approve` or `changes_requested`, and bounded nonempty review text. Extra
   keys, tool calls, wrong bindings and malformed responses produce no verdict.
7. Existing `review.record_run_review` records the scoped verdict. Producer
   proposals recheck eligibility and material binding at this write and its
   final authority check. The agent then hands back without a successor.
8. Existing person `review.read` gains stored verdicts per revision. A CLI
   `show` command displays the exact revision, verdict and scope before the
   person's separate `review.decide`. Agent access to general review reads
   remains unavailable.

## Failure and size contracts

Use a 300-second lease, above the local adapter's 120-second timeout and below
the existing 3,600-second maximum. Expiry before the verdict means no verdict.
Preparation refuses a complete prompt above 32 KiB UTF-8; nothing is truncated.
The stored review, including its scope prefix, stays within 20,000 characters.

Each logical stage has a stable operation identity. A transport retry reuses
it. Model text is not replayed from the ledger: a lost answer is `ANSWER_LOST`,
with no second provider send. A lost verdict response may mean the write
committed, so uncertainty must not revoke or regenerate its evidence. Report
verdict recording and handback completion as separate facts. Diagnostic output
contains no credentials or content; authorised operator previews are explicit.

## Required evidence

- Real API and PostgreSQL workflow from operator preparation through proposal,
  person approval, independent pickup, broker call, verdict, handback and person
  self-approval. Include author lease contention and failed reviewer runs.
- Client, media, visual, incomplete and oversized material refused before a
  reservation or provider send.
- No material in task-reader responses, operation-register receipts or audit
  rows. Read-only, write-only, foreign-business and foreign-client authority
  cases disclose nothing outside their scope.
- Material changes, stale revisions, wrong fences, same-author actors on fresh
  delegations, revoked authority and expiry during final waits refuse. Use
  separate database connections for the races and exercise replay.
- Lost pickup, model, verdict and handback responses preserve operation
  identities and never infer approval or duplicate provider work.
- Fixed scope prefix stored and displayed; strict parser and actual adapter
  field mapping tested. Existing refusal ordering and person-only decisions
  remain intact.
- One made-up-data run through the application's broker to an authorised
  local Ollama model is required as the pull request's acceptance artefact.
  Deterministic replay tests alone do not complete #3105.

Opus 5.5 reviewed the design and approved its fix check on 11 December 2026.
The eventual implementation still needs independent code review, the
director's read and the applicable conformance checks before merge. No
migration is planned.
