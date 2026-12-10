# Research instruction pin

The reviewed release pin in `packages/core-agent/research/pin.json` covers
three files in that directory. `upstream.txt` is a byte-for-byte copy of the
vendored `.claude/skills/research/SKILL.md`. `run.txt` maps that skill onto one
run and its task. `tools.json` declares search, read and post_summary.

The digest is SHA-256 over a versioned domain, then each part's name, zero
separator, eight-byte big-endian length and original bytes, in upstream,
prompt, tools order. It does not read `skills-lock.json` or use its
`computedHash`. Whitespace is part of each input. Changing a part requires
reviewing the change and replacing the release pin.

`loadResearchInstructions()` reads those fixed files and refuses a missing
file, changed byte, malformed encoding or undeclared tool. It keeps an
immutable text snapshot after validation. The expected release pin belongs
to the server. An agent cannot choose a new pin or an asset path.

The production turn broker still refuses definition references pending #1904
and offers its existing tool catalogue. This pin does not enable research on
that route. Research is being built against fakes under #1671's release.
No live model, Brave call or background agent is started by loading the pin.
