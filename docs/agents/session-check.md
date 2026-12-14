# Check a development session

Run the read-only repository check before implementation:

```sh
bash scripts/agent-session-check.sh
```

Use `--expect` to print the facts a fresh agent session must be able to
identify. The script inspects repository instructions, router wording,
vendored skills, local configuration, and required tools. Read a failure before
trying a workaround. Do not edit global configuration just to make a
repository check pass.

## Inspect loaded context

The committed Claude configuration disables automatic memory. The committed
Codex project configuration disables memory generation and injection for new
trusted project sessions. The repository does not edit user or global
settings. Project policy is not proof of the current session's effective
configuration; Codex skips project layers when the project is untrusted.

For an explicitly memory-off Codex startup, these command-line overrides
take precedence without changing global settings:

```sh
codex -c features.memories=false -c memories.generate_memories=false -c memories.use_memories=false
```

Verify the new session's effective settings before implementation. The
checker reports that runtime proof as unverified until it is supplied. See
[Codex configuration precedence](https://learn.chatgpt.com/docs/config-file/config-basic)
and [memory controls](https://learn.chatgpt.com/docs/config-file/config-reference).

File existence and runtime configuration do not prove what a session loaded.
For each supported runtime, record the actual instruction files, active
router, relevant memory settings, and skill resolution in a fresh session.
Use repository-local context for this project. Another project's identity or
private operating instructions supply no authority here.

An archive without Git history cannot satisfy checks that inspect branch and
head state. Inspect its manifest and files for local foundation review. Repeat
the complete development-session check in the authorised checkout before
implementation. Do not create history just to satisfy an archive check.

## Global boot-load conditions

The global-file check binds each pre-prompt, operating-context or system-prompt
load to its own condition. Work-location paths and prompt-editing references
are not load conditions. Supported directory scopes use “If, and only if, the
current working directory is inside” or “Only when the working directory is
inside”, followed by paths (quote paths containing spaces). A matching scope
or unconditional load is refused. An unfamiliar condition requires inspection
and keeps the check failing; this is not a general natural-language parser.

For a dispatched task session, run `AGENT_TASK=1 bash scripts/agent-session-check.sh`.
This establishes which branch to inspect when the global boot explicitly gives
task agents only their brief and places the pre-prompt load in the immediately
following “Otherwise” branch. It matches the exact task-boot phrases “the brief
is your whole boot” and “Load only what it names”; rewording requires inspection.
Without that task context the checker requires
inspection. The variable declares the session context; it does not prove what
the runtime loaded. Independent foreign loads remain checked in either case.

## Proof limits

No historical workstation transcript is a portable runtime receipt. A clean
session must be verified in the environment that will do the work. This page
records the procedure and does not claim that every supported runtime has
passed it for the current candidate.
