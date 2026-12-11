# Source licence headers

Project-authored code carries one licence identifier near the top of the file,
after any shebang:

```ts
// SPDX-License-Identifier: AGPL-3.0-only
```

Use `#` for Python and shell, and `--` for SQL. Keep the identifier exactly
`AGPL-3.0-only`; the project does not grant the later-version option.
The full licence and project notice remain in [LICENSE](../../LICENSE) and
[NOTICE](../../NOTICE).

`pnpm spdx` checks tracked and non-ignored new JavaScript, TypeScript, Python,
shell and SQL files, including source-based configuration and extensionless
Husky hooks. It requires one correct header within the first six lines.
`pnpm spdx:cases` checks that missing, wrong and duplicate headers are rejected.
Both run in `pnpm check` and therefore in the CI `local checks` job.

The applied migration `migrations/20261114140700_audit_served_at.sql` has no
source header. Adding one would change its recorded checksum
and block upgrades. The check exempts only that exact path with SHA256
`8af038da49a22f07b5bc1dd57b28d9fae9faf4f5ed56d732815249b45235608b`.
Changed bytes or another path receive the normal header check. The migration
remains covered by the project's licence. New migrations require a header.

Do not add project headers to third-party skills. They keep their upstream
licences and attribution in `NOTICE`. The check excludes `.claude/skills/`
and its `.codex/skills` link. Licence texts, Markdown, data fixtures, JSON,
YAML and lock files are outside this source-header convention.

Add support before introducing another source language or generated-code
exception. The future Apache-2.0 SDK needs its own reviewed path and licence
rule before SDK files are introduced; it is not implemented here.

This enforces a repository convention. Legal review of the wider licensing
arrangements remains outstanding.
