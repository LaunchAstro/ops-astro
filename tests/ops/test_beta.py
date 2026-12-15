# SPDX-License-Identifier: AGPL-3.0-only
"""Offline command-boundary proofs for the beta release tools."""
import json
import hashlib
import fcntl
import os
import shutil
import shlex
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
        self.root = Path(self.tmp.name).resolve()
        self.repo = self.root / 'clone'
        self.repo.mkdir()
        self.builder_path = BUILDER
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
body=d.get('body','Section: docs')
if a[:2]==['pr','list']:
 print(json.dumps([{'number':2,'headRefOid':d['open'],'body':body,'labels':[{'name':'beta-only'}],'isDraft':False}]))
elif a[:2]==['pr','view']:print(body)
elif a[0]=='api':
 endpoint=next(x for x in a[1:] if x.startswith('repos/'))
 if '/commits/' in endpoint:
  row={'number':1,'state':d.get('state','closed'),'merged_at':d.get('merged_at','2026-01-01'),'merge_commit_sha':d['tip'],'head':{'sha':d['head']},'base':{'ref':d.get('base_ref','main'),'repo':{'full_name':'example/repository'}},'body':body,'labels':d.get('labels',[])}
  if d.get('broken'): sys.exit(7)
  print(json.dumps([[row]*(2 if d.get('ambiguous') else 1)]))
 else:
  print(json.dumps([d.get('comments',[])]))
else:sys.exit(91)
''')
        gh.chmod(0o755)
        self.config = self.root / 'config.json'
        self.cfg = {'schema': 1, 'repo': 'example/repository', 'clone': str(self.repo),
                    'round': str(self.root / 'round'), 'state': str(self.root / 'state'),
                    'work': str(self.root / 'work'), 'rules': str(self.rules),
                    'required_live_commit': self.base, 'security_reader': 'fixture-reader'}
        self.save_config()
        self.env.update(BETA_CONFIG=str(self.config), BETA_TEST_CALLS=str(self.calls),
                        BETA_TEST_METADATA=str(self.metadata))
        curl = self.bin / 'curl'
        curl.write_text('#!/bin/sh\nprintf \'%s\\n\' \'{"build":"' + self.base[:12] + '"}\'\n')
        curl.chmod(0o755)
        vercel = self.bin / 'vercel'
        vercel.write_text('#!/bin/sh\nexit 91\n')
        vercel.chmod(0o755)

    def save_config(self):
        self.config.write_text(json.dumps(self.cfg))

    def release_config(self):
        Path(self.cfg['round']).mkdir(exist_ok=True)
        self.cfg['event_argv'] = ['/usr/bin/true']
        self.cfg['publishing'] = {
            'stable_host': 'stable.example.invalid', 'beta_host': 'beta.example.invalid',
            'stable_project': 'stable-project', 'beta_project': 'beta-project',
            'org': 'fixture-org', 'scope': 'fixture-scope', 'account': 'fixture-account',
            'cli_major': 50, 'enabled': True, 'deploy_lock': str(self.root / 'deploy.lock'),
            'command_path': self.env['PATH'], 'heavy_argv': ['/usr/bin/nice', '-n', '19'],
            'gate_argv': ['/usr/bin/true'], 'build_commands': [[sys.executable, str(self.root / 'build.py'), '{output}']],
            'build_flags': {'VITE_OPS_TASK_SPLIT': 'true'}, 'max_load': 9999, 'min_free_bytes': 0}
        (self.root / 'build.py').write_text('''import json, pathlib, subprocess, sys
p=pathlib.Path(sys.argv[1]);p.mkdir()
stamp=subprocess.check_output(['git','rev-parse','--short=12','HEAD'],text=True).strip()
(p/'build.json').write_text(json.dumps({'build':stamp}))
(p/'index.html').write_text('verified bytes')
''')
        self.save_config()
        self.seal()

    def provider(self):
        provider = self.root / 'provider.json'
        provider.write_text(json.dumps({'stable': 'stable-old.vercel.app', 'beta': 'beta-old.vercel.app',
                                        'stamp': '', 'calls': []}))
        # The configured PATH owns every external executable, including isolated CLI environments.
        (self.bin / 'vercel').write_text('''#!/usr/bin/env python3
import json, os, pathlib, sys, time
p=pathlib.Path(''' + repr(str(provider)) + ''')
d=json.loads(p.read_text());a=sys.argv[1:]
project=os.environ.get('VERCEL_PROJECT_ID')
d['calls'].append({'argv':a,'project':project,'stray':os.environ.get('VITE_STRAY')})
if a[0]=='curl': assert '--scope' not in a[a.index('--')+1:], 'scope passed through to curl'
if '--scope' in a:
 i=a.index('--scope'); del a[i:i+2]
if a==['whoami']:
 if d.get('tamper'):
  pathlib.Path(d['tamper']).write_text('changed during provider preflight')
 print('fixture-account')
elif a==['--version']: print('Vercel CLI 50.1.0')
elif a==['deploy','--help']:
 print('--skip-domain',file=sys.stderr);p.write_text(json.dumps(d));sys.exit(2)
elif a[0]=='inspect':
 role='stable' if project=='stable-project' else 'beta'
 url=d[role] if a[1].endswith('.invalid') else a[1].removeprefix('https://')
 print(json.dumps({'target':'production','readyState':'READY','projectId':project,'url':url}))
elif a[0]=='deploy':
 if d.get('hold_on_deploy'):
  d['hold_pid']=os.getpid();p.write_text(json.dumps(d))
  pathlib.Path(d['hold_on_deploy']).touch();time.sleep(10)
 if d.get('fail_deploy'): p.write_text(json.dumps(d));sys.exit(7)
 assert project=='beta-project' and '--skip-domain' in a and '--prebuilt' in a
 d['stamp']=json.loads(pathlib.Path('.vercel/output/build.json').read_text())['build']
 if d.get('move_stable'): d['stable']='stable-moved.vercel.app'
 n=d.get('uploads',0)+1;d['uploads']=n
 url='beta-new'+(str(n) if n>1 else '')+'.vercel.app'
 d.setdefault('stamps',{})[url]=d['stamp']
 if not d.get('empty_output'): print('https://'+url)
elif a[:2]==['alias','set']:
 if d.get('fail_alias'): p.write_text(json.dumps(d));sys.exit(7)
 assert project=='beta-project' and a[-1]=='beta.example.invalid'
 d['beta']=a[2].removeprefix('https://')
elif a[0]=='curl':
 assert '--scope' not in a[a.index('--')+1:], 'scope passed through to curl'
 target=a[a.index('--deployment')+1].removeprefix('https://')
 if target=='beta.example.invalid':target=d['beta']
 if a[1]=='/build.json': print(json.dumps({'build':d['stamps'][target]}))
 elif a[1]=='/api/health': print(json.dumps({'ok': not (d.get('bad_health') and 'beta.example.invalid' in a)}))
 else: print('200')
else: sys.exit(92)
p.write_text(json.dumps(d))
''')
        return provider

    def seal(self):
        state = Path(self.cfg['state'])
        state.mkdir(exist_ok=True)
        names = ['beta-build.sh', 'beta-build.py', 'beta-candidates.py', 'beta_runtime.py', 'beta-exclude.txt']
        hashed = lambda p: hashlib.sha256(Path(p).read_bytes()).hexdigest()
        for name in names:
            target = self.repo / 'scripts/ops' / name
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(self.builder_path.parent / name, target)
        self.git('add', 'scripts/ops')
        if self.git('diff', '--cached', '--name-only').stdout:
            self.git('commit', '-q', '-m', 'Fixture payload source')
        source = self.git('rev-parse', 'HEAD').stdout.strip()
        seal = {'schema': 1, 'source_head': source, 'config_sha256': hashed(self.config),
                'rules_sha256': hashed(self.rules), 'files': {n: hashed(BUILDER.parent / n) for n in names}}
        (state / 'PUBLIC-CHECK-PASS').write_text(json.dumps(seal))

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
        self.assertIn(self.tip, result.stdout)
        plan = json.loads(result.stdout)
        self.assertEqual([(m['sha'], m['status']) for m in plan['merges']], [(self.tip, 'IN')])
        calls = [json.loads(line) for line in self.calls.read_text().splitlines()]
        self.assertFalse(any(a[:2] == ['pr', 'list'] for a in calls), calls)

    def builder(self, *args):
        return subprocess.run(['bash', str(self.builder_path), *args], env=self.env,
                              text=True, capture_output=True, timeout=15)

    def test_round_hold_prevents_build_before_any_work(self):
        round_path = Path(self.cfg['round'])
        round_path.mkdir()
        (round_path / 'BETA-HOLD').touch()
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

    def test_changed_output_refuses_before_provider_write(self):
        self.release_config()
        built = self.builder('build')
        self.assertEqual(built.returncode, 0, built.stderr)
        identifier = built.stdout.strip()
        (Path(self.cfg['state']) / 'builds' / identifier / 'output/index.html').write_text('tampered')
        published = self.builder('publish', identifier)
        self.assertNotEqual(published.returncode, 0)
        self.assertIn('output bytes changed', published.stderr)

    def test_publish_is_beta_only_skip_domain_and_clean_environment(self):
        self.release_config()
        provider = self.provider()
        self.env['VITE_STRAY'] = 'must-not-reach-build-or-cli'
        built = self.builder('build')
        self.assertEqual(built.returncode, 0, built.stderr)
        published = self.builder('publish', built.stdout.strip())
        self.assertEqual(published.returncode, 0, published.stderr)
        data = json.loads(provider.read_text())
        self.assertEqual(data['stable'], 'stable-old.vercel.app')
        self.assertEqual(data['beta'], 'beta-new.vercel.app')
        writes = [c for c in data['calls'] if c['argv'][0] in ('deploy', 'alias') and '--help' not in c['argv']]
        self.assertEqual([c['argv'][0] for c in writes], ['deploy', 'alias'])
        self.assertTrue(all(c['project'] == 'beta-project' and c['stray'] is None for c in writes))

    def test_all_holds_refuse_all_mutating_actions(self):
        self.release_config()
        for root, name in [('round', 'PIPELINE-STOP'), ('round', 'BETA-HOLD'), ('state', 'STOPPED')]:
            path = Path(self.cfg[root]) / name
            path.parent.mkdir(exist_ok=True)
            path.touch()
            for action in ('build', 'cycle', 'publish', 'rollback'):
                with self.subTest(marker=name, action=action):
                    result = self.builder(action)
                    self.assertNotEqual(result.returncode, 0)
                    self.assertIn(name, result.stderr)
            path.unlink()

    def test_config_target_change_invalidates_seal(self):
        self.release_config()
        self.cfg['publishing']['beta_project'] = 'another-project'
        self.save_config()
        result = self.builder('build')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('PUBLIC-CHECK-PASS', result.stderr)

    def test_allow_pr_override_is_refused(self):
        self.rules.write_text(self.rules.read_text() + 'allow-pr 1\n')
        result = self.selector()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('invalid exclusion rule', result.stderr)

    def test_stable_move_latches_stop_without_alias_or_stable_write(self):
        self.release_config()
        provider = self.provider()
        data = json.loads(provider.read_text()); data['move_stable'] = True
        provider.write_text(json.dumps(data))
        built = self.builder('build')
        self.assertEqual(built.returncode, 0, built.stderr)
        result = self.builder('publish', built.stdout.strip())
        self.assertNotEqual(result.returncode, 0)
        self.assertTrue((Path(self.cfg['state']) / 'STOPPED').exists())
        calls = json.loads(provider.read_text())['calls']
        self.assertFalse(any(c['argv'][0] in ('alias', 'promote', 'rollback') for c in calls))

    def test_failed_upload_never_aliases(self):
        self.release_config()
        provider = self.provider()
        data = json.loads(provider.read_text()); data['fail_deploy'] = True
        provider.write_text(json.dumps(data))
        built = self.builder('build')
        self.assertEqual(built.returncode, 0, built.stderr)
        result = self.builder('publish', built.stdout.strip())
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse(any(c['argv'][0]=='alias' for c in json.loads(provider.read_text())['calls']))

    def metadata_update(self, **values):
        data = json.loads(self.metadata.read_text()); data.update(values)
        self.metadata.write_text(json.dumps(data))

    def test_missing_ambiguous_open_or_excluded_metadata_never_admits(self):
        original = self.metadata.read_text()
        cases = ({'body': ''}, {'ambiguous': True}, {'state': 'open'}, {'merged_at': None},
                 {'base_ref': 'beta'}, {'body': 'Section: auth'},
                 {'labels': [{'name': 'blocked'}]})
        self.rules.write_text(self.rules.read_text() + 'label blocked\n')
        for case in cases:
            self.metadata.write_text(original); self.metadata_update(**case)
            with self.subTest(case=case):
                result = self.selector()
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(json.loads(result.stdout)['merges'][0]['status'], 'OUT')

    def test_failed_metadata_refuses_whole_plan(self):
        self.metadata_update(broken=True)
        self.assertNotEqual(self.selector().returncode, 0)

    def test_security_read_is_exact_head_reader_and_latest_canonical_record(self):
        self.rules.write_text('path private/**\nallow-section docs\nserver docs/**\n')
        def record(body, number=1, reader='fixture-reader'):
            return {'user': {'login': reader}, 'body': body + '\nScope: fixture server paths\nTests: offline proof',
                    'id': number, 'created_at': '2026-01-01', 'updated_at': '2026-01-01'}
        passed = record('Security read: pass head=' + self.merged_head)
        cases = [([], 'OUT'), ([record('SECREAD1 pass')], 'OUT'),
                 ([record('Security read: pass head=' + self.base)], 'OUT'),
                 ([record(passed['body'], reader='other-reader')], 'OUT'), ([passed], 'IN'),
                 ([passed, record('Security read: findings head=' + self.merged_head, 2)], 'OUT'),
                 ([dict(passed, body='Security read: pass head=' + self.merged_head)], 'OUT'),
                 ([dict(passed, updated_at='2026-12-01'), record('Security read: findings head=' + self.merged_head, 2)], 'OUT')]
        for comments, expected in cases:
            self.metadata_update(comments=comments)
            result = self.selector()
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(json.loads(result.stdout)['merges'][0]['status'], expected)

    def test_excluded_rename_source_is_detected(self):
        self.git('checkout', '-q', '-b', 'rename')
        self.git('mv', 'docs/base.md', 'docs/renamed.md')
        self.git('commit', '-q', '-m', 'rename forbidden source')
        head = self.git('rev-parse', 'HEAD').stdout.strip()
        self.git('checkout', '-q', 'main'); self.git('merge', '-q', '--no-ff', 'rename', '-m', 'rename merge')
        self.metadata_update(tip=self.git('rev-parse', 'HEAD').stdout.strip(), head=head)
        self.rules.write_text('path docs/base.md\nallow-section docs\nserver server/**\n')
        result = self.selector()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('excluded path: docs/base.md', json.loads(result.stdout)['merges'][-1]['reason'])

    def test_plan_while_stopped_creates_no_build_state(self):
        Path(self.cfg['round']).mkdir()
        (Path(self.cfg['round']) / 'BETA-HOLD').touch()
        result = self.builder('plan', '--base', self.base)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout)['holds'], ['BETA-HOLD'])
        self.assertFalse(Path(self.cfg['state']).exists())

    def test_each_payload_edit_invalidates_named_commit_seal(self):
        payload = self.root / 'payload'; payload.mkdir()
        for name in ('beta-build.sh', 'beta-build.py', 'beta-candidates.py', 'beta_runtime.py', 'beta-exclude.txt'):
            shutil.copyfile(BUILDER.parent / name, payload / name)
        self.builder_path = payload / 'beta-build.sh'
        self.release_config()
        self.assertEqual(self.builder('check').returncode, 0)
        for name in ('beta-build.sh', 'beta-build.py', 'beta-candidates.py', 'beta_runtime.py', 'beta-exclude.txt'):
            path = payload / name; original = path.read_bytes()
            path.write_bytes(original + b'\n# changed\n')
            with self.subTest(file=name):
                result = self.builder('check')
                self.assertNotEqual(result.returncode, 0)
                self.assertIn('PUBLIC-CHECK-PASS', result.stderr)
            path.write_bytes(original)

    def test_main_move_refuses_publish_before_provider_write(self):
        self.release_config(); provider = self.provider()
        built = self.builder('build')
        self.assertEqual(built.returncode, 0, built.stderr)
        self.commit('docs/later.md', 'later direct commit')
        result = self.builder('publish', built.stdout.strip())
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('main moved', result.stderr)
        self.assertEqual(json.loads(provider.read_text())['calls'], [])

    def test_shared_projects_and_unapproved_build_environment_refuse(self):
        self.release_config()
        original = dict(self.cfg['publishing'])
        for update, diagnostic in (({'beta_project': 'stable-project'}, 'not independent'),
                                   ({'build_flags': {'NODE_OPTIONS': '--eval=bad'}}, 'unapproved build flags'),
                                   ({'gate_argv': ['relative-command']}, 'absolute executable')):
            self.cfg['publishing'] = dict(original, **update); self.save_config(); self.seal()
            result = self.builder('build')
            self.assertNotEqual(result.returncode, 0)
            self.assertIn(diagnostic, result.stderr)

    def test_foreign_worktree_refuses(self):
        self.release_config()
        self.cfg['work'] = self.cfg['clone']; self.save_config(); self.seal()
        result = self.builder('build')
        self.assertIn('overlaps', result.stderr)
        self.assertTrue((self.repo / 'docs/base.md').exists())

    def test_window_lock_blocks_publish(self):
        self.release_config(); provider = self.provider()
        with (self.root / 'deploy.lock').open('w') as handle:
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
            result = self.builder('publish', 'not-needed')
            self.assertNotEqual(result.returncode, 0)
            self.assertIn('holds the lock', result.stderr)
        self.assertEqual(json.loads(provider.read_text())['calls'], [])

    def test_bad_post_alias_health_latches_beta_stop(self):
        self.release_config(); provider = self.provider()
        data = json.loads(provider.read_text()); data['bad_health'] = True
        provider.write_text(json.dumps(data))
        built = self.builder('build')
        self.assertEqual(built.returncode, 0, built.stderr)
        result = self.builder('publish', built.stdout.strip())
        self.assertNotEqual(result.returncode, 0)
        self.assertTrue((Path(self.cfg['state']) / 'STOPPED').exists())

    def test_hold_during_build_kills_owned_process_before_late_write(self):
        self.release_config()
        (self.root / 'build.py').write_text('''import pathlib,time
pathlib.Path(''' + repr(self.cfg['round']) + ''').mkdir(exist_ok=True)
pathlib.Path(''' + repr(self.cfg['round'] + '/BETA-HOLD') + ''').touch()
time.sleep(10)
pathlib.Path(''' + repr(str(self.root / 'forbidden-late-write')) + ''').touch()
''')
        result = self.builder('build')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('BETA-HOLD', result.stderr)
        self.assertFalse((self.root / 'forbidden-late-write').exists())
        self.assertEqual(list(Path(self.cfg['work']).iterdir()), [])

    def test_rollback_uses_compatible_beta_history_only(self):
        self.release_config(); provider = self.provider()
        for _ in range(2):
            built = self.builder('build')
            self.assertEqual(built.returncode, 0, built.stderr)
            published = self.builder('publish', built.stdout.strip())
            self.assertEqual(published.returncode, 0, published.stderr)
        result = self.builder('rollback')
        self.assertEqual(result.returncode, 0, result.stderr)
        data = json.loads(provider.read_text())
        self.assertEqual(data['beta'], 'beta-new.vercel.app')
        self.assertEqual(data['stable'], 'stable-old.vercel.app')
        self.assertFalse(any(c['argv'][0] in ('promote','rollback') for c in data['calls']))
        before = len(data['calls'])
        again = self.builder('rollback')
        self.assertNotEqual(again.returncode, 0, again.stdout)
        self.assertEqual(len(json.loads(provider.read_text())['calls']), before)

    def test_output_symlink_refuses_before_provider(self):
        self.release_config(); provider = self.provider()
        built = self.builder('build')
        self.assertEqual(built.returncode, 0, built.stderr)
        output = Path(self.cfg['state']) / 'builds' / built.stdout.strip() / 'output'
        (output / 'external').symlink_to(self.config)
        result = self.builder('publish', built.stdout.strip())
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('unsafe output', result.stderr)
        self.assertEqual(json.loads(provider.read_text())['calls'], [])
        (output / 'external').unlink()
        moved = output.with_name('outside-output'); output.rename(moved)
        output.symlink_to(moved, target_is_directory=True)
        result = self.builder('publish', built.stdout.strip())
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('unsafe output', result.stderr)
        self.assertEqual(json.loads(provider.read_text())['calls'], [])

    def test_failed_alias_latches_stop_without_retry(self):
        self.release_config(); provider = self.provider()
        data = json.loads(provider.read_text()); data['fail_alias'] = True
        provider.write_text(json.dumps(data))
        built = self.builder('build')
        self.assertEqual(built.returncode, 0, built.stderr)
        result = self.builder('publish', built.stdout.strip())
        self.assertNotEqual(result.returncode, 0)
        self.assertTrue((Path(self.cfg['state']) / 'STOPPED').exists())
        self.assertEqual(sum(c['argv'][0]=='alias' for c in json.loads(provider.read_text())['calls']), 1)

    def test_new_seal_for_new_config_does_not_reauthorise_old_output(self):
        self.release_config(); provider = self.provider()
        built = self.builder('build')
        self.assertEqual(built.returncode, 0, built.stderr)
        self.cfg['publishing']['beta_project'] = 'another-beta-project'
        self.save_config(); self.seal()
        result = self.builder('publish', built.stdout.strip())
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('different source', result.stderr)
        self.assertEqual(json.loads(provider.read_text())['calls'], [])

    def test_malformed_or_wrong_source_seal_refuses(self):
        self.release_config()
        path = Path(self.cfg['state']) / 'PUBLIC-CHECK-PASS'
        original = json.loads(path.read_text())
        for value in (dict(original, source_head=self.base), dict(original, schema=True),
                      dict(original, files={}), dict(original, surprise='unknown')):
            path.write_text(json.dumps(value))
            result = self.builder('check')
            self.assertNotEqual(result.returncode, 0)
            self.assertIn('PUBLIC-CHECK-PASS', result.stderr)
        path.write_text('{"schema":1,"schema":1}')
        self.assertNotEqual(self.builder('check').returncode, 0)

    def test_rollback_never_falls_back_to_stable(self):
        self.release_config(); provider = self.provider()
        (Path(self.cfg['state']) / 'beta-deployments.jsonl').write_text(json.dumps({'base':self.tip})+'\n')
        result = self.builder('rollback')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('no compatible previous beta', result.stderr)
        self.assertEqual(json.loads(provider.read_text())['calls'], [])
        history = Path(self.cfg['state']) / 'beta-deployments.jsonl'
        history.write_text('\n'.join(json.dumps({'base':self.tip}) for _ in range(2))+'\n')
        result = self.builder('rollback')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('no compatible previous beta', result.stderr)
        self.assertEqual(json.loads(provider.read_text())['calls'], [])

    def test_output_changed_during_preflight_refuses_upload(self):
        self.release_config(); provider = self.provider()
        built = self.builder('build')
        self.assertEqual(built.returncode, 0, built.stderr)
        path = Path(self.cfg['state']) / 'builds' / built.stdout.strip() / 'output/index.html'
        data = json.loads(provider.read_text()); data['tamper'] = str(path)
        provider.write_text(json.dumps(data))
        result = self.builder('publish', built.stdout.strip())
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('output bytes changed', result.stderr)
        self.assertFalse(any(c['argv'][0] in ('deploy','alias') and '--help' not in c['argv']
                             for c in json.loads(provider.read_text())['calls']))

    def test_empty_upload_reply_refuses_without_traceback_or_alias(self):
        self.release_config(); provider = self.provider()
        built = self.builder('build')
        self.assertEqual(built.returncode, 0, built.stderr)
        data = json.loads(provider.read_text()); data['empty_output'] = True
        provider.write_text(json.dumps(data))
        result = self.builder('publish', built.stdout.strip())
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn('Traceback', result.stderr)
        self.assertFalse(any(c['argv'][0]=='alias' for c in json.loads(provider.read_text())['calls']))

    def test_hold_during_provider_write_stops_owned_process_and_prevents_alias(self):
        self.release_config(); provider = self.provider()
        built = self.builder('build')
        self.assertEqual(built.returncode, 0, built.stderr)
        data = json.loads(provider.read_text()); data['hold_on_deploy'] = self.cfg['round'] + '/BETA-HOLD'
        provider.write_text(json.dumps(data))
        result = self.builder('publish', built.stdout.strip())
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('BETA-HOLD', result.stderr)
        data = json.loads(provider.read_text())
        self.assertFalse(any(c['argv'][0]=='alias' for c in data['calls']))
        with self.assertRaises(ProcessLookupError): os.kill(data['hold_pid'], 0)

    def test_git_fsmonitor_cannot_execute_outside_build_wrapper(self):
        self.release_config()
        monitor = self.bin / 'monitor'
        canary = self.root / 'unwrapped-monitor'
        monitor.write_text('#!/usr/bin/env python3\nfrom pathlib import Path\nPath(' + repr(str(canary)) + ').touch()\nprint("")\n')
        monitor.chmod(0o755)
        self.git('config', 'core.fsmonitor', shlex.quote(str(monitor)))
        self.git('status', '--porcelain')
        self.assertTrue(canary.exists(), 'positive canary proves the configured monitor runs')
        canary.unlink()
        built = self.builder('build')
        self.assertEqual(built.returncode, 0, built.stderr)
        self.assertFalse(canary.exists())

    def test_missing_round_and_dangling_hold_refuse(self):
        self.release_config()
        Path(self.cfg['round']).rmdir()
        result = self.builder('build')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('round is unavailable', result.stderr)
        Path(self.cfg['round']).mkdir()
        (Path(self.cfg['round']) / 'BETA-HOLD').symlink_to(self.root / 'absent')
        result = self.builder('build')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('BETA-HOLD', result.stderr)


if __name__ == '__main__':
    unittest.main()
