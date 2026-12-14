#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
"""Check supported boot-load clauses; unfamiliar conditions need inspection.

This inspects instruction text, not the effective context of a running model.
Only paths in a load's own directory condition decide whether it applies.
"""

from __future__ import annotations

import fnmatch
import os
import re
import sys
from pathlib import Path


TARGET = re.compile(r"pre-?prompt|operating context|system prompt", re.I)
LOAD = re.compile(
    r"(?<![\w/-])(?:load|loads|loaded|loading|follow|read|reads)(?![\w/-])", re.I
)
# Explicit editing references are not instructions to load that context.
EDIT_REFERENCE = re.compile(
    r"^(?:(?:#+ [\w ]+ )?before adding a rule or a memory anywhere\b|"
    r"edit (?:the )?(?:pre-?prompt|system prompt)(?: file)? only in\b|"
    r"before editing (?:the )?(?:pre-?prompt|system prompt), follow\b|"
    r"edit it only in the vault:|changes? to (?:this file, )?(?:the )?"
    r"(?:pre-?prompt|system prompt)(?: or memory)? (?:need approval|are proposals))",
    re.I,
)
SCOPE = re.compile(
    r"^(?:Scope rule\.\s*)?(?:If,? and only if,?|Only when)\s+"
    r"(?:the )?(?:current )?working directory is inside\s+",
    re.I,
)
PATH = re.compile(r'[`"]([^`"]+)[`"]|((?:~|\$HOME)?/[^\s,;`"]+)')


def directory_scope(prefix: str, root: str) -> bool | None:
    """True/False for a supported directory condition; None for unclear prose."""
    scope = SCOPE.match(prefix)
    if not scope:
        return None
    condition = prefix[scope.end():]
    paths = []
    for match in PATH.finditer(condition):
        candidate = match[1] or match[2]
        if not candidate.startswith(("/", "~/", "$HOME/")):
            return None
        paths.append(candidate)
    # Accept only the list connective words of the supported scope form.
    # Exceptions or additional predicates cannot silently become a path list.
    remainder = PATH.sub("", condition)
    remainder = re.sub(
        r"\b(one|of|these|folders|or|any|worktree|then|should|you)\b",
        "", remainder, flags=re.I,
    )
    if not paths or re.sub(r"[\s:,.-]", "", remainder):
        return None
    for candidate in paths:
        expanded = os.path.expanduser(
            candidate.replace("$HOME/", os.path.expanduser("~/"), 1)
        )
        expanded = os.path.normpath(expanded)
        if not any(char in expanded for char in "*?["):
            expanded = os.path.realpath(expanded)
        if fnmatch.fnmatchcase(root, expanded) or fnmatch.fnmatchcase(
            root, expanded.rstrip("/") + "/*"
        ):
            return True
    return False


def check(text: str, root: str, task_context: str) -> str | None:
    task_boot = False
    # Keep a multiline scope/list with its load, but separate Markdown sections
    # and named boot branches even when no blank line separates them.
    blocks = re.split(r"\n\s*\n|(?=^#+\s)|(?=^- \*\*)", text, flags=re.M)
    for block in blocks:
        clause = " ".join(block.split())
        if not clause:
            continue
        otherwise_task_boot = task_boot and clause.startswith("- **Otherwise**")
        task_boot = clause.startswith("- **Task agent**") and all(
            part in clause for part in (
                "AGENT_TASK=1", "the brief is your whole boot", "Load only what it names"
            )
        )
        # Inspect each sentence so an editing reference or a supported load
        # cannot hide an independent load written with an unfamiliar verb.
        for sentence in re.split(r'[.!?](?:[`)"]*\s|$)', clause):
            if not TARGET.search(sentence):
                continue
            recognised = any(
                TARGET.search(sentence[load.end():]) for load in LOAD.finditer(sentence)
            )
            editing = EDIT_REFERENCE.match(sentence.strip()) and len(TARGET.findall(sentence)) == 1
            if not recognised and not editing:
                return "needs inspection: unrecognised foreign-load wording"
        loads = [
            load for load in LOAD.finditer(clause)
            if TARGET.search(re.split(
                r"[.!?](?:[`)\"]*\s|$)", clause[load.end():], maxsplit=1
            )[0])
        ]
        if not loads:
            continue
        if otherwise_task_boot:
            if task_context == "1":
                continue
            return (
                "needs inspection: the otherwise boot load is active or task "
                "context is unconfirmed (AGENT_TASK=1)"
            )
        # A second directive or an unfamiliar predicate must not inherit the
        # first directive's condition. Require inspection instead of guessing.
        if len(loads) != 1:
            return "needs inspection: multiple load/read directives in one clause"
        load = loads[0]
        prefix = clause[:load.start()]
        if re.search(r"\b(if|when|unless|except|otherwise)\b", clause[load.end():], re.I):
            return "needs inspection: condition follows the foreign load"
        applies = directory_scope(prefix, root)
        if applies is True:
            return "foreign load condition includes this directory"
        if applies is False:
            continue
        if prefix.strip() or re.search(r"\b(if|when|unless|except|only)\b", clause, re.I):
            return "needs inspection: unrecognised foreign-load condition"
        return "unconditional foreign load"
    return None


if __name__ == "__main__":
    try:
        source = Path(sys.argv[1]).read_text()
        problem = check(
            source, os.path.realpath(sys.argv[2]), os.environ.get("AGENT_TASK", "")
        )
    except (OSError, UnicodeError) as error:
        print(f"needs inspection: cannot read global instructions ({type(error).__name__})")
        sys.exit(1)
    if problem:
        print(problem)
        sys.exit(1)
    print("no applicable foreign load in supported clauses; effective context remains unverified")
