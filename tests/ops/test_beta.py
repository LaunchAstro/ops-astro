# SPDX-License-Identifier: AGPL-3.0-only
"""Offline command-boundary proofs for the beta release tools."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[2]
SELECTOR = Path(os.environ.get('BETA_TEST_SELECTOR', ROOT / 'scripts/ops/beta-candidates.py'))
BUILDER = Path(os.environ.get('BETA_TEST_BUILDER', ROOT / 'scripts/ops/beta-build.sh'))


class BetaCommands(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix='beta proof ')
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.repo = self.root / 'clone'
        self.repo.mkdir()
        self.bin = self.root / 'bin'
        self.bin.mkdir()
        self.env = dict(os.environ, PATH=str(self.bin) + os.pathsep + os.environ['PATH'])
        self.git('init', '-q', '-b', 'main')
        self.git('config', 'user.name', 'Fixture')
        self.git('config', 'user.email', 'fixture@example.invalid')
        self.git('config', 'commit.gpgsign', 'false')
        self.base = self.commit('docs/base.md', 'base')
        self.git('checkout', '-q', '-b', 'merged')
        self.merged_head = self.commit('docs/merged.md', 'merged')
        self.git('checkout', '-q', 'main')
        self.git('merge', '-q', '--no-ff', 'merged', '-m', 'Merge pull request #1 from fixture/merged')
        self.tip = self.git('rev-parse', 'HEAD').stdout.strip()
        self.git('checkout', '-q', '-b', 'open')
        self.open_head = self.commit('docs/open.md', 'open')
        self.git('update-ref', 'refs/pull/2/head', self.open_head)
        self.git('checkout', '-q', 'main')
        self.git('remote', 'add', 'origin', str(self.repo))
        self.git('fetch', '-q', 'origin')
        self.rules = self.root / 'rules.txt'
        self.rules.write_text('path private/**\nallow-section docs\nserver server/**\n')
        self.calls = self.root / 'calls.jsonl'
        self.metadata = self.root / 'metadata.json'
        self.metadata.write_text(json.dumps({'tip': self.tip, 'open': self.open_head, 'head': self.merged_head}))
        gh = self.bin / 'gh'
        gh.write_text('''#!/usr/bin/env python3
import json,os,sys
from pathlib import Path
a=sys.argv[1:]
with open(os.environ['BETA_TEST_CALLS'],'a') as f:f.write(json.dumps(a)+'\\n')
d=json.loads(Path(os.environ['BETA_TEST_METADATA']).read_text())
body='Section: docs'
if a[:2]==['pr','list']:
 print(json.dumps([{'number':2,'headRefOid':d['open'],'body':body,'labels':[{'name':'beta-only'}],'isDraft':False}]))
elif a[:2]==['pr','view']:print(body)
elif a[0]=='api':
 endpoint=next(x for x in a[1:] if x.startswith('repos/'))
 if '/commits/' in endpoint:
  print(json.dumps([[{'number':1,'state':'closed','merged_at':'2026-01-01','merge_commit_sha':d['tip'],'head':{'sha':d['head']},'base':{'ref':'main','repo':{'full_name':'example/repository'}},'body':body,'labels':[]}]]))
 else:
  record={'t':'2026-01-01','b':'Reviewer: Opus 5.5 (medium)\\nHead SHA: '+d['open']+'\\nVerdict: approve'}
  print(json.dumps(record))
else:sys.exit(91)
''')
        gh.chmod(0o755)
        self.config = self.root / 'config.json'
        self.cfg = {'schema': 1, 'repo': 'example/repository', 'clone': str(self.repo),
                    'round': str(self.root / 'round'), 'state': str(self.root / 'state'),
                    'work': str(self.root / 'work'), 'rules': str(self.rules),
                    'required_live_commit': self.base, 'security_reader': 'fixture-reader'}
        self.save_config()
        self.env.update(BETA_CONFIG=str(self.config), BETA_EXCLUDE=str(self.rules),
                        BETA_EVENTS=str(self.root / 'absent'), BETA_TRIAGE=str(self.root / 'absent'),
                        BETA_TEST_CALLS=str(self.calls), BETA_TEST_METADATA=str(self.metadata))
        curl = self.bin / 'curl'
        curl.write_text('#!/bin/sh\nprintf \'%s\\n\' \'{"build":"' + self.base[:12] + '"}\'\n')
        curl.chmod(0o755)

    def save_config(self):
        self.config.write_text(json.dumps(self.cfg))

    def git(self, *args):
        return subprocess.run(['git', *args], cwd=self.repo, env=self.env,
                              text=True, capture_output=True, check=True)

    def commit(self, name, contents):
        p = self.repo / name
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(contents)
        self.git('add', name)
        self.git('commit', '-q', '-m', contents)
        return self.git('rev-parse', 'HEAD').stdout.strip()

    def selector(self, *extra):
        return subprocess.run([sys.executable, '-B', str(SELECTOR), str(self.repo), self.base, *extra],
                              env=self.env, text=True, capture_output=True)

    def test_plan_never_admits_reviewed_open_or_beta_only_pr(self):
        result = self.selector()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertNotIn('PR\tIN\t2\t', result.stdout)
        self.assertIn(self.tip, result.stdout)
        plan = json.loads(result.stdout)
        self.assertEqual([(m['sha'], m['status']) for m in plan['merges']], [(self.tip, 'IN')])
        calls = [json.loads(line) for line in self.calls.read_text().splitlines()]
        self.assertFalse(any(a[:2] == ['pr', 'list'] for a in calls), calls)

    def builder(self, *args):
        return subprocess.run(['bash', str(BUILDER), *args], env=self.env,
                              text=True, capture_output=True, timeout=15)

    def test_round_hold_prevents_build_before_any_work(self):
        round_path = Path(self.cfg['round'])
        round_path.mkdir()
        (round_path / 'BETA-HOLD').touch()
        for name, body in [('pgrep', 'exit 1'), ('sysctl', 'echo "{ 999 999 999 }"')]:
            stub = self.bin / name
            stub.write_text('#!/bin/sh\n' + body + '\n')
            stub.chmod(0o755)
        self.env.update(BETA_ROOT=str(round_path), BETA_STATE=self.cfg['state'],
                        BETA_EVENTS=str(round_path / 'events.log'), BETA_PATH=self.env['PATH'])
        result = self.builder('build')
        self.assertNotEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn('BETA-HOLD', result.stderr)
        self.assertFalse(Path(self.cfg['state']).exists())

    def test_live_without_host_fix_refuses_before_build_or_write(self):
        self.cfg['required_live_commit'] = self.tip
        self.cfg['publishing'] = {'stable_host': 'stable.example.invalid'}
        self.save_config()
        result = self.builder('build')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('live lacks required_live_commit', result.stderr)
        self.assertFalse(Path(self.cfg['state']).exists())

    def test_missing_seal_refuses_before_build_or_write(self):
        self.cfg['publishing'] = {'stable_host': 'stable.example.invalid'}
        self.save_config()
        result = self.builder('build')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('PUBLIC-CHECK-PASS', result.stderr)
        self.assertFalse(Path(self.cfg['state']).exists())


if __name__ == '__main__':
    unittest.main()
