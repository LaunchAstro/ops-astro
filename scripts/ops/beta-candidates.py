#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
"""Print a pinned JSON plan containing eligible merged changes only."""
import json
from pathlib import Path
import re
import sys

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
from beta_runtime import ancestor, config, digest, full_commit, git, pages, refuse


def glob_re(pattern):
    out, i = '', 0
    while i < len(pattern):
        if pattern.startswith('**/', i):
            out += '(?:.*/)?'; i += 3
        elif pattern.startswith('**', i):
            out += '.*'; i += 2
        elif pattern[i] == '*':
            out += '[^/]*'; i += 1
        elif pattern[i] == '?':
            out += '[^/]'; i += 1
        else:
            out += re.escape(pattern[i]); i += 1
    return re.compile('^' + out + '$')


def rules(path):
    answer = {'path': [], 'section': set(), 'label': set(), 'allow-section': set(), 'server': []}
    for raw in Path(path).read_text().splitlines():
        line = raw.split('#', 1)[0].strip()
        if not line:
            continue
        fields = line.split()
        if len(fields) != 2 or fields[0] not in answer:
            refuse('invalid exclusion rule')
        kind, value = fields
        if kind in ('path', 'server'):
            answer[kind].append(glob_re(value))
        else:
            answer[kind].add(value.lower())
    if any(not answer[key] for key in ('path', 'server', 'allow-section')):
        refuse('incomplete exclusion rules')
    return answer


def changed(clone, parent, tip):
    return [p for p in git(clone, 'diff', '--no-renames', '--name-only', '-z', parent, tip).split('\0') if p]


def path_problem(paths, policy):
    for path in paths:
        if path.startswith(('migrations/', 'supabase/')):
            return 'database path excluded'
        if any(rx.fullmatch(path) for rx in policy['path']):
            return 'excluded path: ' + path
    return ''


def security_pass(cfg, pr):
    head = pr['head']['sha']
    records = []
    for item in pages(f"repos/{cfg['repo']}/issues/{pr['number']}/comments?per_page=100"):
        if item.get('user', {}).get('login') != cfg['security_reader']:
            continue
        first = (item.get('body') or '').splitlines()
        match = re.fullmatch(r'Security read: (pass|findings) head=([0-9a-f]{40})', first[0] if first else '')
        if match and match[2] == head:
            complete = all(re.search(r'(?m)^' + name + r':[ \t]*\S[^\r\n]*$', item['body'])
                           for name in ('Scope', 'Tests'))
            records.append((item.get('created_at', ''), item.get('id', 0), match[1] if complete else 'findings'))
    return bool(records) and sorted(records)[-1][2] == 'pass'


def plan(cfg, base, tip=None):
    clone = cfg['clone']
    full_commit(clone, base)
    if tip is None:
        git(clone, 'fetch', '-q', 'origin', '+refs/heads/main:refs/remotes/origin/main')
        tip = git(clone, 'rev-parse', 'origin/main')
    full_commit(clone, tip)
    ancestor(clone, base, tip)
    policy = rules(cfg['rules'])
    records = []
    for sha in git(clone, 'rev-list', '--first-parent', '--reverse', base + '..' + tip).split():
        parents = git(clone, 'rev-list', '--parents', '-n1', sha).split()[1:]
        matches = [pr for pr in pages(f"repos/{cfg['repo']}/commits/{sha}/pulls?per_page=100")
                   if pr.get('merge_commit_sha') == sha and pr.get('state') == 'closed'
                   and pr.get('merged_at') and pr.get('base', {}).get('ref') == 'main'
                   and pr.get('base', {}).get('repo', {}).get('full_name') == cfg['repo']]
        reason, pr = '', None
        if len(matches) != 1 or len(parents) != 2:
            reason = 'unproven PR merge or unsupported merge history'
        else:
            pr = matches[0]
            if (pr.get('draft') or not isinstance(pr.get('body'), str)
                    or not isinstance(pr.get('labels'), list)
                    or any(not isinstance(label, dict) or not isinstance(label.get('name'), str)
                           for label in pr['labels'])):
                reason = 'incomplete or draft PR metadata'
            if pr.get('head', {}).get('sha') != parents[1]:
                reason = 'PR head differs from merge parent'
            paths = changed(clone, parents[0], sha)
            reason = reason or path_problem(paths, policy)
            sections = re.findall(r'(?m)^Section: ([A-Za-z0-9_.-]+)\s*$', pr.get('body') or '')
            if not reason and (len(sections) != 1 or sections[0].lower() not in policy['allow-section']
                               or sections[0].lower() in policy['section']):
                reason = 'Section excluded or absent'
            if not reason and any(label['name'].lower() in policy['label'] for label in pr.get('labels', [])):
                reason = 'label excluded'
            if not reason and any(rx.fullmatch(path) for path in paths for rx in policy['server']):
                if not security_pass(cfg, pr):
                    reason = 'canonical security read absent or findings'
        records.append({'sha': sha, 'pr': pr['number'] if pr else None,
                        'status': 'OUT' if reason else 'IN', 'reason': reason or 'eligible merged change'})
    return {'schema': 1, 'base': base, 'main': tip, 'rules_sha256': digest(cfg['rules']), 'merges': records}


def main():
    cfg = config()
    if len(sys.argv) != 3 or Path(sys.argv[1]).resolve() != Path(cfg['clone']).resolve():
        refuse('usage: beta-candidates.py <configured clone> <full base SHA>')
    print(json.dumps(plan(cfg, sys.argv[2]), sort_keys=True))


if __name__ == '__main__':
    try:
        main()
    except (ValueError, OSError, KeyError, TypeError) as error:
        print('beta-candidates: refused: ' + str(error), file=sys.stderr)
        sys.exit(1)
