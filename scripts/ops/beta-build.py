#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
"""Build pinned merged changes; publication requires external release evidence."""
import argparse
from contextlib import contextmanager
from datetime import datetime, timezone
import fcntl
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import uuid

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
from beta_runtime import CODE, ancestor, command, config, digest, full_commit, git, read_json, refuse, seal

spec = importlib.util.spec_from_file_location('beta_candidates', CODE / 'beta-candidates.py')
selector = importlib.util.module_from_spec(spec)
spec.loader.exec_module(selector)


def holds(cfg):
    return [name for path, name in ((Path(cfg['round']) / 'PIPELINE-STOP', 'PIPELINE-STOP'),
                                   (Path(cfg['round']) / 'BETA-HOLD', 'BETA-HOLD'),
                                   (Path(cfg['state']) / 'STOPPED', 'STOPPED')) if os.path.lexists(path)]


def active(cfg):
    stopped = holds(cfg)
    if stopped:
        refuse('paused: ' + ', '.join(stopped))


def live_base(cfg):
    settings = cfg.get('publishing', {})
    host = settings.get('stable_host', '')
    if not isinstance(host, str) or not re.fullmatch(r'[a-z0-9]+(?:[a-z0-9.-]*[a-z0-9])?', host):
        refuse('publishing.stable_host required to read live base')
    value = json.loads(command('curl', '--fail', '--silent', '--show-error', '--max-time', '15',
                               'https://' + host + '/build.json')).get('build', '')
    if not isinstance(value, str) or not selector.re.fullmatch(r'[0-9a-f]{12,40}', value):
        refuse('live build stamp is invalid')
    base = git(cfg['clone'], 'rev-parse', '--verify', value + '^{commit}')
    return full_commit(cfg['clone'], base)


def prerequisite(cfg, base):
    try:
        full_commit(cfg['clone'], cfg['required_live_commit'])
        ancestor(cfg['clone'], cfg['required_live_commit'], base)
    except ValueError:
        refuse('live lacks required_live_commit')


def paths_safe(cfg):
    roots = {key: Path(cfg[key]) for key in ('work', 'state', 'clone', 'round')}
    for path in roots.values():
        if path.resolve() != path or path == Path(path.anchor):
            refuse('unsafe or symlinked root')
    work = roots['work']
    if any(work == path or work in path.parents or path in work.parents
           for key, path in roots.items() if key != 'work'):
        refuse('work root overlaps a protected root')
    state = roots['state']
    if any(state == path or state in path.parents or path in state.parents
           for key, path in roots.items() if key in ('clone', 'round')):
        refuse('state root overlaps a protected root')


@contextmanager
def locked(path):
    if path.is_symlink():
        refuse('symlinked lock')
    with path.open('a') as handle:
        try:
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            refuse('another release holds the lock')
        yield


def write_json(path, value):
    path.write_text(json.dumps(value, sort_keys=True) + '\n')


def settings(cfg):
    argv(cfg.get('event_argv'))
    data = cfg.get('publishing', {})
    keys = {'stable_host', 'beta_host', 'stable_project', 'beta_project', 'org', 'scope', 'account',
            'cli_major', 'enabled', 'deploy_lock', 'command_path', 'heavy_argv', 'gate_argv',
            'build_commands', 'build_flags', 'max_load', 'min_free_bytes'}
    if set(data) != keys:
        refuse('incomplete publishing configuration')
    for key in ('stable_host', 'beta_host'):
        if not isinstance(data[key], str) or not re.fullmatch(r'[a-z0-9]+(?:[a-z0-9.-]*[a-z0-9])?', data[key]):
            refuse('invalid host field')
    if data['stable_host'] == data['beta_host'] or data['stable_project'] == data['beta_project']:
        refuse('release targets are not independent')
    for key in ('stable_project', 'beta_project', 'org', 'scope', 'account'):
        if not isinstance(data[key], str) or not re.fullmatch(r'[\w-]+', data[key]):
            refuse('invalid publishing identity')
    if type(data['enabled']) is not bool or not data['enabled']:
        refuse('publication is not enabled by the operator')
    if type(data['cli_major']) is not int or data['cli_major'] < 1:
        refuse('invalid CLI major')
    for name in ('heavy_argv', 'gate_argv'):
        argv(data[name])
    if not isinstance(data['build_commands'], list) or not data['build_commands']:
        refuse('build_commands must be nonempty')
    for row in data['build_commands']:
        argv(row)
    if (not isinstance(data['command_path'], str) or not data['command_path']
            or any(not Path(p).is_absolute() for p in data['command_path'].split(os.pathsep))):
        refuse('absolute command_path entries required')
    lock = Path(data['deploy_lock'])
    if not lock.is_absolute() or lock.resolve() != lock or lock == Path(lock.anchor):
        refuse('unsafe deploy_lock')
    if (not isinstance(data['build_flags'], dict) or set(data['build_flags']) != {'VITE_OPS_TASK_SPLIT'}
            or data['build_flags']['VITE_OPS_TASK_SPLIT'] != 'true'):
        refuse('unapproved build flags')
    if (type(data['max_load']) not in (int, float) or not 0 < data['max_load'] < float('inf')
            or type(data['min_free_bytes']) is not int or data['min_free_bytes'] < 0):
        refuse('invalid machine pressure limits')
    return data


def argv(value):
    if (not isinstance(value, list) or not value or not all(isinstance(v, str) and v
            and not any(c in v for c in '\0\r\n') for v in value) or not Path(value[0]).is_absolute()):
        refuse('command arrays require an absolute executable and plain arguments')


def event(cfg, kind, payload):
    command(*cfg['event_argv'], '--root', cfg['round'], '--author', 'Beta', '--event', kind, '--payload', payload)


def ready(cfg, base):
    active(cfg)
    current = live_base(cfg)
    prerequisite(cfg, current)
    if current != base:
        refuse('live base changed; plan again')
    return seal(cfg)


def vcs(cfg, role, *args):
    data = settings(cfg)
    env = {key: os.environ[key] for key in ('HOME', 'TMPDIR') if key in os.environ}
    env.update(PATH=data['command_path'], VERCEL_ORG_ID=data['org'],
               VERCEL_PROJECT_ID=data[role + '_project'], VERCEL_TELEMETRY_DISABLED='1')
    with tempfile.TemporaryDirectory(prefix='beta-cli-') as folder:
        return command('vercel', args[0], '--scope', data['scope'], *args[1:], cwd=folder, env=env,
                       guard=lambda: active(cfg))


def inspect(cfg, role, target):
    if target != settings(cfg)[role + '_host'] and not re.fullmatch(r'https://[a-z0-9-]{1,100}\.vercel\.app', target):
        refuse('invalid deployment address')
    data = json.loads(vcs(cfg, role, 'inspect', target, '--format', 'json'))
    expected = settings(cfg)[role + '_project']
    if (not isinstance(data, dict) or data.get('target') != 'production' or data.get('readyState') != 'READY'
            or data.get('projectId') != expected or not re.fullmatch(r'[a-z0-9-]+\.vercel\.app', data.get('url', ''))):
        refuse('deployment identity not confirmed')
    return 'https://' + data['url']


def provenance(cfg, receipt, frozen=True):
    git(cfg['clone'], 'fetch', '-q', 'origin', '+refs/heads/main:refs/remotes/origin/main')
    current = git(cfg['clone'], 'rev-parse', 'origin/main')
    if frozen and current != receipt['plan']['main']:
        refuse('main moved; build again')
    ancestor(cfg['clone'], receipt['plan']['main'], current)
    actual = selector.plan(cfg, receipt['plan']['base'], receipt['plan']['main'])
    if actual != receipt['plan']:
        refuse('saved plan differs from verified merged changes')


def build(cfg, base):
    approval = ready(cfg, base)
    data = settings(cfg)
    if os.getloadavg()[0] >= data['max_load'] or shutil.disk_usage(cfg['state']).free < data['min_free_bytes']:
        refuse('machine pressure; try a later cycle')
    planned = selector.plan(cfg, base)
    receipt = {'plan': planned, 'approval': approval, 'source_head': approval['source_head'], 'applied': [], 'skipped': []}
    identifier = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ') + '-' + uuid.uuid4().hex[:8]
    out = Path(cfg['state']) / 'builds' / identifier
    out.mkdir(parents=True, mode=0o700)
    Path(cfg['work']).mkdir(parents=True, exist_ok=True, mode=0o700)
    wt = Path(tempfile.mkdtemp(prefix='candidate-', dir=cfg['work']))
    wt.rmdir()
    git(cfg['clone'], 'worktree', 'add', '-q', '--detach', str(wt), base)
    try:
        for item in planned['merges']:
            active(cfg)
            if item['status'] != 'IN':
                continue
            patch = subprocess.run(['git', '-c', 'core.fsmonitor=false', 'diff', '--binary', '--no-renames', item['sha'] + '^1', item['sha']],
                                   cwd=cfg['clone'], capture_output=True, check=True).stdout
            applied = subprocess.run(['git', '-c', 'core.fsmonitor=false', 'apply', '--3way', '--index'], cwd=wt, input=patch, capture_output=True)
            if applied.returncode:
                git(wt, 'reset', '--hard', 'HEAD')
                receipt['skipped'].append(item['sha'])
                continue
            tree = git(wt, 'write-tree')
            env = dict(os.environ, GIT_AUTHOR_NAME='Beta build', GIT_AUTHOR_EMAIL='beta@example.invalid',
                       GIT_COMMITTER_NAME='Beta build', GIT_COMMITTER_EMAIL='beta@example.invalid')
            commit = command('git', '-c', 'commit.gpgsign=false', 'commit-tree', tree, '-p', 'HEAD',
                             '-m', 'Beta merged change ' + item['sha'], cwd=wt, env=env)
            git(wt, 'update-ref', 'HEAD', commit)
            receipt['applied'].append(item['sha'])
        problem = selector.path_problem(selector.changed(wt, base, 'HEAD'), selector.rules(cfg['rules']))
        if problem:
            refuse('assembled tree guard: ' + problem)
        provenance(cfg, receipt)
        ready(cfg, base)
        clean = {key: os.environ[key] for key in ('HOME', 'TMPDIR') if key in os.environ}
        clean.update(PATH=data['command_path'], **data['build_flags'])
        commands = [data['gate_argv']] + data['build_commands']
        for index, argv in enumerate(commands):
            ready(cfg, base)
            expanded = [arg.replace('{worktree}', str(wt)).replace('{base}', base)
                        .replace('{output}', str(out / 'output')) for arg in argv]
            command(*data['heavy_argv'], *expanded, cwd=wt, env=clean,
                    guard=lambda: active(cfg), log=out / ('step-' + str(index) + '.log'))
        receipt['stamp'] = git(wt, 'rev-parse', '--short=12', 'HEAD')
        if read_json(out / 'output/build.json').get('build') != receipt['stamp']:
            refuse('release output has the wrong build stamp')
        if git(wt, 'status', '--porcelain', '--untracked-files=no'):
            refuse('build changed tracked files')
        ready(cfg, base)
        receipt['output_sha256'] = output_hashes(out / 'output')
        write_json(out / 'receipt.json', receipt)
        event(cfg, 'BETA-BUILT', 'id=' + identifier + ' main=' + planned['main'] + ' base=' + base)
        return identifier
    finally:
        git(cfg['clone'], 'worktree', 'remove', '--force', str(wt))


def output_hashes(root):
    if root.is_symlink() or not root.is_dir():
        refuse('unsafe output root')
    result = {}
    for path in sorted(root.rglob('*')):
        if path.is_symlink() or not (path.is_file() or path.is_dir()):
            refuse('unsafe output entry')
        if path.is_file():
            result[str(path.relative_to(root))] = digest(path)
    if not result:
        refuse('empty release output')
    return result


def build_receipt(cfg, identifier):
    if not identifier or not re.fullmatch(r'\d{8}T\d{6}Z-[a-f0-9]{8}', identifier):
        refuse('invalid build identifier')
    out = Path(cfg['state']) / 'builds' / identifier
    if out.resolve() != out:
        refuse('symlinked build path')
    return out, read_json(out / 'receipt.json')


def pre_write(cfg, receipt, frozen=True):
    approval = ready(cfg, receipt['plan']['base'])
    if receipt['approval'] != approval:
        refuse('release evidence belongs to different source')
    provenance(cfg, receipt, frozen)
    data = settings(cfg)
    if vcs(cfg, 'beta', 'whoami') != data['account']:
        refuse('provider account not confirmed')


def alias(cfg, receipt, target, frozen=True):
    pre_write(cfg, receipt, frozen)
    target = inspect(cfg, 'beta', target)
    event(cfg, 'BETA-WRITE', 'action=alias main=' + receipt['plan']['main'])
    active(cfg)
    try:
        vcs(cfg, 'beta', 'alias', 'set', target, settings(cfg)['beta_host'])
    except ValueError:
        stop(cfg, 'beta alias write outcome unconfirmed')


def stop(cfg, reason):
    (Path(cfg['state']) / 'STOPPED').touch()
    event(cfg, 'BETA-STABLE-CHANGED' if reason.startswith('stable') else 'BETA-RED', reason)
    refuse(reason + '; beta STOPPED; operator must reconcile')


def stable_same(cfg, before):
    try:
        after = inspect(cfg, 'stable', settings(cfg)['stable_host'])
    except ValueError:
        stop(cfg, 'stable identity unreadable after write')
    if after != before:
        stop(cfg, 'stable changed during beta release')


def probe(cfg, target, stamp):
    build = json.loads(vcs(cfg, 'beta', 'curl', '/build.json', '--deployment', target, '--', '--fail', '--silent', '--max-time', '15'))
    health = json.loads(vcs(cfg, 'beta', 'curl', '/api/health', '--deployment', target, '--', '--fail', '--silent', '--max-time', '15'))
    status = vcs(cfg, 'beta', 'curl', '/', '--deployment', target, '--', '--silent', '--max-time', '15', '--output', '/dev/null', '--write-out', '%{http_code}')
    if (not isinstance(build, dict) or not isinstance(health, dict)
            or build.get('build') != stamp or health.get('ok') is not True or status != '200'):
        refuse('beta deployment probes failed')


def publish(cfg, identifier):
    out, receipt = build_receipt(cfg, identifier)
    if output_hashes(out / 'output') != receipt['output_sha256']:
        refuse('output bytes changed')
    pre_write(cfg, receipt)
    event(cfg, 'BETA-WRITE', 'action=deploy id=' + identifier)
    active(cfg)
    data = settings(cfg)
    if read_json(out / 'output/build.json').get('build') != receipt['stamp']:
        refuse('output stamp differs from build evidence')
    before = inspect(cfg, 'stable', data['stable_host'])
    version = vcs(cfg, 'beta', '--version')
    if not re.search(r'\b' + str(data['cli_major']) + r'\.\d+\.\d+', version):
        refuse('unreviewed provider CLI major')
    # Help may exit 2 and print to stderr. It is a read, not a successful deployment.
    help_result = subprocess.run([shutil.which('vercel', path=data['command_path']), 'deploy', '--help'],
                                 capture_output=True, text=True, timeout=15,
                                 env={'PATH': data['command_path']})
    if '--skip-domain' not in help_result.stdout + help_result.stderr:
        refuse('provider CLI does not list --skip-domain')
    pre_write(cfg, receipt)
    with tempfile.TemporaryDirectory(prefix='beta-upload-') as folder:
        destination = Path(folder) / '.vercel/output'
        destination.parent.mkdir()
        shutil.copytree(out / 'output', destination, symlinks=False)
        if output_hashes(destination) != receipt['output_sha256']:
            refuse('output bytes changed before upload')
        env = {key: os.environ[key] for key in ('HOME', 'TMPDIR') if key in os.environ}
        env.update(PATH=data['command_path'], VERCEL_ORG_ID=data['org'], VERCEL_PROJECT_ID=data['beta_project'],
                   VERCEL_TELEMETRY_DISABLED='1')
        answer = command('vercel', 'deploy', '--prebuilt', '--prod', '--skip-domain', '--scope', data['scope'],
                         cwd=folder, env=env, guard=lambda: active(cfg)).splitlines()
        target = answer[-1] if answer else ''
    target = inspect(cfg, 'beta', target)
    stable_same(cfg, before)
    probe(cfg, target, receipt['stamp'])
    alias(cfg, receipt, target)
    stable_same(cfg, before)
    try:
        probe(cfg, data['beta_host'], receipt['stamp'])
        if inspect(cfg, 'beta', data['beta_host']) != target:
            refuse('beta alias does not serve the intended deployment')
    except ValueError:
        stop(cfg, 'beta health or alias unconfirmed after write')
    history = Path(cfg['state']) / 'beta-deployments.jsonl'
    with history.open('a') as handle:
        handle.write(json.dumps({'id': identifier, 'target': target, 'base': receipt['plan']['base']}) + '\n')
    event(cfg, 'BETA-PUBLISHED', 'id=' + identifier + ' main=' + receipt['plan']['main'])
    print('BETA-PUBLISHED ' + identifier)


def rollback(cfg, base):
    records = [json.loads(line) for line in (Path(cfg['state']) / 'beta-deployments.jsonl').read_text().splitlines()]
    if len(records) < 2 or records[-2]['base'] != base or records[-1].get('action') == 'rollback':
        refuse('no compatible previous beta release')
    previous = records[-2]
    _, receipt = build_receipt(cfg, previous['id'])
    before = inspect(cfg, 'stable', settings(cfg)['stable_host'])
    probe(cfg, previous['target'], receipt['stamp'])
    alias(cfg, receipt, previous['target'], frozen=False)
    stable_same(cfg, before)
    try:
        probe(cfg, settings(cfg)['beta_host'], receipt['stamp'])
    except ValueError:
        stop(cfg, 'beta health unconfirmed after rollback')
    with (Path(cfg['state']) / 'beta-deployments.jsonl').open('a') as handle:
        handle.write(json.dumps(dict(previous, action='rollback')) + '\n')
    event(cfg, 'BETA-ROLLBACK', 'id=' + previous['id'])
    print('BETA-ROLLBACK ' + previous['id'])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=('plan', 'check', 'build', 'publish', 'cycle', 'rollback'))
    parser.add_argument('id', nargs='?')
    parser.add_argument('--base', help='read-only plan using an explicit full base commit')
    args = parser.parse_args()
    cfg = config()
    if args.action == 'check':
        print(seal(cfg)['source_head'])
        return
    if args.action == 'plan':
        result = selector.plan(cfg, args.base or live_base(cfg))
        result['holds'] = holds(cfg)
        print(json.dumps(result, sort_keys=True))
        return
    active(cfg)
    paths_safe(cfg)
    base = live_base(cfg)
    prerequisite(cfg, base)
    seal(cfg)
    if not Path(cfg['round']).is_dir():
        refuse('configured round is unavailable')
    if args.base:
        refuse('--base is for read-only planning only')
    state = Path(cfg['state'])
    state.mkdir(parents=True, exist_ok=True, mode=0o700)
    with locked(state / '.lock'):
        active(cfg)
        if args.action in ('build', 'cycle'):
            identifier = build(cfg, base)
            if args.action == 'cycle':
                with locked(Path(settings(cfg)['deploy_lock'])):
                    publish(cfg, identifier)
            else:
                print(identifier)
        else:
            with locked(Path(settings(cfg)['deploy_lock'])):
                if args.action == 'publish':
                    publish(cfg, args.id)
                else:
                    rollback(cfg, base)


if __name__ == '__main__':
    try:
        main()
    except (ValueError, OSError, KeyError, TypeError, subprocess.SubprocessError) as error:
        print('beta-build: refused: ' + str(error), file=sys.stderr)
        sys.exit(1)
