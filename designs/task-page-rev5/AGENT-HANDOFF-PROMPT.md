# Agent handoff prompt

Use the standalone artifact in this folder as the visual reference and `IMPLEMENTATION-BRIEF.md` as the behavioural and data contract.

## Objective

Create the next Hub task-detail mockup pass so every proposed element and state can be previewed before production wiring. Work in the mockup only unless separately authorised to change the Hub. Preserve the existing Hub visual language while implementing the information hierarchy shown in `index.html`.

## Required composition

Build one shared task surface with Team and Agent views over the same task record.

Above both tabs, include:

1. Task identity and client/project context
2. Whose move, Task status, Due and Rank as the primary strip
3. Stage, Ad hoc, Client access and Linked page as secondary metadata
4. Full-width flexible tags
5. Shared Description and Done when
6. Compact Blocked by and Unlocks relationships

The Team tab must show one ordered subtask list, derived progress, Team/Agent ownership, time, and Team/Client/All Activity comments. Client comments are immutable sources. Add a “Create change request” action that creates a triaged task or subtask while preserving the source comment link. It must not launch an agent automatically.

The Agent tab must be ordered as:

1. Current Run summary: state, current job, progress, blocker and next action
2. Expandable dependency workflow with parallel jobs grouped together
3. Staged Output with exact version, short hash, preview, evidence and publish state
4. Version-bound Discuss and Approve actions
5. Structured Agent Brief: Objective, Inputs, Constraints, Done when and Output
6. Collapsed Context and permissions
7. Collapsed Skills and composition
8. Collapsed Run details and token/model ledger
9. Collapsed Rank calculation

## Remove or demote

- Remove Priority because Rank already controls ordering.
- Remove the human-facing category column, but retain a machine routing lane if the system needs it.
- Remove duplicate Description/Agent Brief content.
- Remove duplicate Composed from sections and token totals.
- Remove empty Page Link fields.
- Do not lead with token usage or an always-open model ledger.
- Do not show the full graph by default.
- Do not mirror every internal graph job into board subtasks.

## State model

Keep these vocabularies distinct:

- Stage: Intake, Strategy, Delivery, Reporting
- Task status: Active, Needs review, Waiting on client, Completed
- Run state: Queued, Triage, Executing, Staged, Awaiting approval, Live, Failed, Rolled back
- Clearance: Observe, Draft, Configure, Spend, Break-glass

## Behaviour constraints

- Approval binds to one exact artefact version. Any mutation invalidates it.
- Completing a subtask never publishes or authorises spend.
- A retry creates a new run attempt and preserves the previous one.
- Graph arrows represent real dependencies only.
- Independent jobs may run in parallel and converge into a typed artefact.
- Every job records bounded inputs, typed output, executor, dependencies, state, evidence and timestamps.
- Each run receives a selected context snapshot, not the whole client dossier.
- Every visible control must map to an explicit record change or event.

## Mockup states to produce

Preview populated, empty and loading lists; active, review, waiting and complete tasks; queued, executing, awaiting approval, failed and rolled-back runs; generating, staged, superseded, approved and published artefacts; pending, approved, rejected, expired and invalidated gates; and missing-source or permission-denied context.

## Acceptance gate

Do not call the mockup complete until:

- the task's primary state is understandable in under five seconds;
- Team and Agent clearly share one task contract;
- Current Run leads the Agent tab;
- the exact staged version and consequence of approval are explicit;
- client-comment provenance survives conversion;
- graph jobs and visible subtasks remain distinct;
- tokens, attempts and formulas stay secondary;
- keyboard focus and narrow-screen layouts are usable; and
- every UI state above has a reviewable preview.

Return the updated mockup, a component/state inventory, and a short mapping from each component to the intended Hub entity or event. Do not merge or port the mockup into the Hub until Nathan explicitly approves that next step.
