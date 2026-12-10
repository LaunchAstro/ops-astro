# Hub Task Surface revision 4

## Implementation brief and agent handoff

**Status:** meeting prototype and proposed UI contract  
**Date:** 11 August 2026  
**Scope:** Hub task detail surface, agent runs, subtasks, comments, staged outputs and gates  
**Merge status:** not approved for production merge by this document

## The decision

The Hub task should be the shared operational record. Graph engineering should power how agent work runs beneath that record, but the task card should not become a graph editor or observability console.

Team and Agent are views over one task. Shared intent, ownership, completion conditions and dependencies sit above the tabs. The Team view coordinates human-visible work and conversation. The Agent view explains the current run, its staged output and the decision needed from a person.

## Record model

| Record           | Meaning                                                | Surface                       |
| ---------------- | ------------------------------------------------------ | ----------------------------- |
| Task             | Human-facing commitment and shared contract            | Board and task detail         |
| Subtask          | Human-visible portion of a task                        | Team tab                      |
| Job              | Internal execution step with dependencies              | Current Run and run detail    |
| Agent            | Executor assigned to a job                             | Run detail                    |
| Run              | One versioned attempt to execute a graph               | Agent tab                     |
| Artefact         | Typed, versioned output with evidence                  | Staged Output                 |
| Gate             | Human or policy decision before a consequential action | Current Run and Staged Output |
| Comment          | Immutable source message or internal discussion        | Team tab                      |
| Context snapshot | Selected references and permissions supplied to a run  | Agent detail                  |

Do not automatically create board subtasks from internal jobs. A subtask exists when a person benefits from seeing or owning that portion of work. A graph job exists because an executor needs a bounded input, output and dependency contract.

## Required information hierarchy

### Shared task header

Place above Team and Agent tabs:

1. Breadcrumb, client/project and task identity
2. Primary operational strip: **Whose move, Task status, Due, Rank**
3. Secondary metadata: Stage, Ad hoc, Client access, Linked page
4. Flexible tags across the available width
5. Shared Description
6. Shared Done when
7. Blocked by and Unlocks

Do not duplicate Description inside the Agent tab. The Agent brief is structured execution context and should contain Objective, Inputs, Constraints, Done when and Output.

### Team tab

1. One ordered subtask list
2. Progress derived from non-archived completed subtasks
3. Team or Agent ownership on every subtask
4. Time summary
5. Team, Client and All Activity comment filters
6. Client comment conversion into a triaged task/subtask with source provenance
7. Team comment composer

Completing a subtask must never publish a staged artefact or authorise an external action.

### Agent tab

Order the view as:

1. Current Run summary
2. Staged Output and human gate
3. Agent Brief
4. Context and permissions, collapsed
5. Skills and composition, collapsed
6. Run details and token/model ledger, collapsed
7. Rank calculation, collapsed

The Current Run summary must answer, without opening detail:

- What state is the run in?
- What job is current?
- How much is complete?
- What is blocking it?
- What happens next?

The full workflow graph is expandable. Use arrows only for real dependencies. Represent independent sibling jobs as a parallel group. Do not use the workflow to reproduce every implementation event.

## Four separate state vocabularies

| Layer           | Purpose                   | Proposed values                                                                 |
| --------------- | ------------------------- | ------------------------------------------------------------------------------- |
| Stage           | Business/customer journey | Intake, Strategy, Delivery, Reporting                                           |
| Task status     | Team coordination         | Active, Needs review, Waiting on client, Completed                              |
| Agent run state | Execution lifecycle       | Queued, Triage, Executing, Staged, Awaiting approval, Live, Failed, Rolled back |
| Clearance       | Permitted consequence     | Observe, Draft, Configure, Spend, Break-glass                                   |

These should not be compressed into a single Status field.

## Exact UI changes

### Keep

- Whose move
- Explainable rank
- One sequential subtask list
- Team, Client and All Activity comments
- Staged output
- Clearance
- Skills
- Full-width tags
- Ad hoc and client access
- Global activity history

### Add

- Shared Done when
- Task status distinct from business stage
- Current Run summary
- Compact Blocked by and Unlocks relationships
- Exact artefact version and short hash
- Approval bound to that artefact version
- Selected context snapshot with source references and timestamp
- Client comment provenance across derived work
- Expandable workflow graph
- Empty, loading, blocked, failed, completed, superseded and permission-denied states

### Move or collapse

- Move Stage, Ad hoc, Client access and Linked page below the primary strip
- Collapse token and model attempt ledger
- Collapse rank calculation
- Collapse scope/clearance explanation
- Collapse skills and composition detail
- Collapse the full workflow graph after the current-run summary

### Remove

- Priority, because rank already expresses ordering
- Human-facing category column; preserve a machine-controlled routing lane if required
- Duplicate Description/Agent brief content
- Duplicate Composed from sections
- Duplicate token totals
- Empty Page Link field
- Always-open per-model run ledger
- Word-heavy state pills where a marker plus label is sufficient

## Behaviour contracts

### Approval

An approval references an exact `artefact_version_id`. Show the version and short hash beside the action. Record actor, decision, timestamp and the exact next operation that becomes eligible. If an artefact changes, invalidate the approval and request it again. Approval does not silently mean publish unless that consequence is plainly stated.

### Client comments

Treat the original client message as immutable input. Replies form a thread; team-only notes remain separate. “Create change request” explicitly creates a task or subtask and preserves `source_comment_id`. The conversion enters triage first and does not automatically launch an agent. The agent receives the relevant comment, a concise thread summary and source references, not the complete client dossier.

### Subtasks

Subtasks have position, owner type, state and archival/supersession history. Progress is derived. Agent-owned subtasks may be advanced by run events, but the event and the UI state change must both be recorded. Ticking a subtask never publishes or authorises spend.

### Runs and jobs

A run is an attempt. A retry creates a new attempt record and preserves the failed one. Each job records owner/executor, inputs, output type, dependencies, state, evidence and timestamps. Jobs only wait on declared dependencies. Independent jobs may execute in parallel and merge into a typed artefact.

### Context

Create a context snapshot per run. It should include client/project identifiers, selected comment/input references, prior artefact references, skills, scope, clearance and snapshot time. Default to the smallest relevant projection. The UI should make the selected sources inspectable without flooding the task card.

## Suggested entity/event mapping

```text
task
  ├─ subtasks[]
  ├─ comments[]
  ├─ relations[]                 blocked_by / unlocks
  ├─ runs[]
  │   ├─ context_snapshot
  │   ├─ jobs[]
  │   │   └─ depends_on[]
  │   ├─ artefact_versions[]
  │   └─ run_events[]
  └─ approvals[]                 exact artefact_version_id
```

Important events include `comment_received`, `change_request_created`, `run_started`, `job_started`, `job_completed`, `artefact_staged`, `approval_requested`, `approval_granted`, `approval_invalidated`, `publish_started`, `publish_completed`, `verification_completed`, `run_failed` and `run_rolled_back`.

## Visual specification

Use the current Hub mockup language: restrained neutral surfaces, thin borders, compact metadata, one violet operational accent and clear typographic hierarchy. The task title and major section names can carry editorial character; operational labels should remain compact and precise.

Do not solve hierarchy with a different colour for every state. At rest, colour should identify the single state requiring attention. Use white space and grouping to separate shared task context, team coordination, agent execution and diagnostics.

The task view must remain usable at laptop and narrow widths. On a narrow screen, primary fields stack, Team and Agent retain the same order, and the workflow becomes a vertical sequence. All controls require visible keyboard focus and semantic labels.

## States the next mockup must preview

For the task: active, needs review, waiting on client and complete.  
For a run: queued, executing, awaiting approval, failed and rolled back.  
For an artefact: generating, staged, superseded, approved and published.  
For a gate: pending, approved, rejected, expired and invalidated.  
For context: available, missing source and permission denied.  
For lists: populated, empty and loading.

## Acceptance checklist

- [ ] Team and Agent share one task header and task ID.
- [ ] Primary state is understandable in under five seconds.
- [ ] Description and Done when are visible before either tab.
- [ ] Agent view begins with Current Run rather than tokens.
- [ ] Current job, progress, blocker and next action are visible at rest.
- [ ] Only real dependencies appear as graph arrows.
- [ ] Parallel jobs are visually grouped.
- [ ] Approval identifies an exact version and consequence.
- [ ] A modified artefact invalidates its approval.
- [ ] Client comment conversion preserves provenance.
- [ ] Internal comments never appear in the Client view.
- [ ] Subtask completion cannot publish by itself.
- [ ] Context references and clearance are inspectable.
- [ ] Tokens, attempts and rank formula are secondary.
- [ ] Empty, loading, failure, blocked and superseded states are designed.
- [ ] Keyboard and responsive behaviour are verified.
- [ ] Every control maps to an explicit record mutation or event.

## Merge sequence

1. Approve the task surface composition and state designs in the mockup.
2. Freeze component names and the entity/event mapping.
3. Inventory equivalent Hub fields and identify migrations rather than renaming by assumption.
4. Implement read-only rendering against fixture data.
5. Wire Team mutations: subtasks and comments.
6. Wire run events, artefacts, context snapshots and approvals.
7. Test permissions and irreversible-action gates.
8. Validate migration with production-shaped data.
9. Merge behind a flag, observe, then promote.

The mockup is the visual contract. This brief is the behavioural and data contract. Neither document alone authorises the final Hub merge.
