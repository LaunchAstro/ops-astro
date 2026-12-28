# Issue tracker

Start at [Build and release Ops Astro #3439](https://github.com/LaunchAstro/ops-astro/issues/3439).
Follow the sub-issues to the area and outcome. Use GitHub Issues in
`LaunchAstro/ops-astro` for all new Ops Astro maps, decisions, specs and
build tickets.

Before filing, search open and closed issues and PRs. Compare acceptance
criteria with the code and tests. Continue the issue that owns the outcome.
If ownership is unclear, flag the candidates on the map for review before
creating or closing anything. Preserve historical references and keep
private material out of public issues.

## Labels and issue types

The tracker uses these issue types.

| Type            | Label                                                                                  | Purpose                                                                   |
| --------------- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Map             | `wayfinder:map`                                                                        | Destination, standing decisions, unresolved questions, and scope.         |
| Decision ticket | `wayfinder:research`, `wayfinder:prototype`, `wayfinder:grilling`, or `wayfinder:task` | One question or prerequisite that clears the route through a map.         |
| Spec            | `ready-for-agent` and a `Spec:` title                                                  | Agreed behaviour and acceptance for a set of build tickets.               |
| Build ticket    | `ready-for-agent`                                                                      | One independently verifiable change with its acceptance and dependencies. |

Older decision tickets can carry `wayfinder:ticket`. Read their parent and
resolution before treating them as build work. Source proposals can retain
`enhancement`; a proposal label does not make an issue ready to build.

Every open ticket also says where it lives and what it is. The Work Map reads
these labels.

| Fact         | Label                                                      | Rule                                                                        |
| ------------ | ---------------------------------------------------------- | --------------------------------------------------------------------------- |
| Section      | `area: <id>`                                               | Exactly one: the section that owns the code, by the section map.            |
| Also touches | `also: <id>`                                               | One for each other section the same change touches.                         |
| Type         | `type: feature`, `type: bug`, `type: chore`, `type: other` | Exactly one.                                                                |
| Bug grade    | `severity:major`, `severity:minor`                         | One on every open bug, except a `sensitive` one, which is graded privately. |

The section ids are in [the section map](../map/sections.json). `area: outside`
means the work is not in this repository. Write `Section: <id>`, `Type: <type>`
and, on a bug, `Severity: <grade>` as lines in the ticket. Code Factory's
[ticket-labels](https://github.com/LaunchAstro/code-factory/blob/main/orchestration/ticket-labels.md)
creates the ticket with the matching labels. Its `Type:` line takes `feature`,
`bug` or `other`.

Specs also carry `ready-for-agent`. A query on that label alone is not a
dispatch queue. Skip `Spec:` issues and check each build ticket's native
blockers and owner before assigning work.

## Wayfinding operations

Each map has Destination, Notes, Decisions so far, Not yet specified, and Out
of scope sections. The map indexes decisions. Their details remain in the
decision tickets and resolution comments. Open work is visible through the
map's native sub-issues rather than a second list in its body.

Use native sub-issues for decisions, specs and build tickets. Preserve
existing groups under the map. Put each clear question on a decision
ticket and link its resolution from the agreed spec. Give each
build ticket named links to its map and spec under Parent, then What to
build, Acceptance criteria and Blocked by. Keep other projects' work in
their repositories and preserve cross-project parents and dependencies
with qualified links, such as [Code Factory's watcher map](https://github.com/LaunchAstro/code-factory/issues/121).

Set GitHub's native Blocked by relationship only for a prerequisite and
match it in the body. A parent or a related PR alone does not block work.
With no blockers, write "None (can start immediately)".

Consider open, unassigned decision and build tickets once their blockers
close. Check that each prerequisite delivered what the ticket needs.
Follow a duplicate or absorbed issue to the work that replaced it.

Assign a ticket to its owner before work starts. Each active build ticket has
one owner and one isolated worktree and branch.

For example, [tracker instructions #3440](https://github.com/LaunchAstro/ops-astro/issues/3440)
and [transfer verification #3441](https://github.com/LaunchAstro/ops-astro/issues/3441)
share parent #3439. Verification depends on the instructions. Read the
children and check the dependency in both directions.

```sh
repo=LaunchAstro/ops-astro
gh issue view 3439 --repo "$repo"
gh api "repos/$repo/issues/3439/sub_issues" --paginate
gh api "repos/$repo/issues/3441/dependencies/blocked_by" --paginate
gh api "repos/$repo/issues/3440/dependencies/blocking" --paginate
```

After a decision resolves, record the answer in a resolution comment, close
the decision ticket, and add a named link with a one-line gist to the map.
Leave unspecified work under Not yet specified until its question is clear.
Work outside the destination belongs under Out of scope.

## Ticket and section declarations

Put one `Section:` line in each issue and PR body, outside code blocks.
Use the owning section's id from [the section map](../map/sections.json) for each
record. Both #3439 and #3441 use `Section: checks`, while #3440
uses `Section: docs`. Its PR carries both declarations at the top level.

```text
Ticket: none
Section: docs
```

Use `Ticket: none` for work outside the plan. For planned work, use the
assigned IDs, such as `Ticket: C80, C81` or `Unit: U32` for a whole unit.
Link the GitHub issue separately. Use `Closes #3440` only when the PR meets
all of that issue's acceptance criteria. For partial work, link the issue
and leave it open.

Repeat the declarations in the [round log](https://github.com/LaunchAstro/code-factory/blob/main/orchestration/events.md)
at boot and when work changes. Use UTC and include `machine=m5` on the M5.

```text
2026-12-21T14:33:40Z BUILD-A BOOTED Ticket: none Section: docs machine=m5
```

Keep Ticket and Section together on BOOTED and TICKET lines. The
`complete` marker records plan ticket completion.

## Build evidence and completion

A build ticket names observable acceptance and required evidence. Its PR
links the ticket and reports what was built and how it was verified.
A change to any of the eight protected components requires that component's
green conformance proof before merge. The components are the domain model,
tenancy wrapper, queue and delivery contracts, gate engine, credential
broker, egress control, sandbox launcher, and migration system. The PR names
the affected component and its proof. Model review cannot replace that check.
See [ADR 0049](../adr/0049-senior-engineer-signed-engagement-stop-authority.md)
and [Contributing](../../CONTRIBUTING.md) for the protected-component rules
and Nathan's acceptance. Protected-component work also carries Sol's approval
of the exact head and a clean security review, as the current tickets require.
Review and merge follow Contributing and the lane's current brief. The
orchestrator owns review and landing.

Acceptance added after a merge needs a separate follow-up ticket when it is
unbuilt. Link that ticket to the map and the original issue, and name the
remaining behaviour. A closed issue or merged PR does not prove later
criteria are complete.

For a delivery example, follow the [client record spec #2641](https://github.com/LaunchAstro/ops-astro/issues/2641)
to the [contact ID ticket #2643](https://github.com/LaunchAstro/ops-astro/issues/2643)
and [merged PR #2679](https://github.com/LaunchAstro/ops-astro/pull/2679).
Compare the PR's verification with the [record reader](../../packages/core-records/src/clients/client-record-read.ts)
and [contact ID tests](../../tests/records/xero-contact-id.test.ts).

Check the PR's merge date and commit on GitHub. Derive Work Map
progress from issues and PRs without a second completion entry. Keep
estimates, issue state, review, merge and release separate. Record live
verification only after checking the released behaviour.
Name the switch-on step and its owner.
Merged work awaiting its switch-on step is still owed.
