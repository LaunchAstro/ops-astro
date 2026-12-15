# SPDX-License-Identifier: AGPL-3.0-only
"""Data-only configuration and subprocess boundaries for beta commands."""
import hashlib
import json
import os
from pathlib import Path
import re
import signal
import subprocess
import time


CODE = Path(__file__).resolve().parent
PAYLOAD = ('beta-build.sh', 'beta-build.py', 'beta-candidates.py', 'beta_runtime.py', 'beta-exclude.txt')
SHA = re.compile(r'[0-9a-f]{40}')


def refuse(message):
    raise ValueError(message)


def unique(pairs):
    answer = {}
    for key, value in pairs:
        if key in answer:
            refuse('duplicate JSON field')
        answer[key] = value
    return answer


def read_json(path):
    return json.loads(Path(path).read_text(), object_pairs_hook=unique)


def config():
    path = os.environ.get('BETA_CONFIG')
    if not path:
        refuse('BETA_CONFIG is required')
    data = read_json(path)
    required = {'schema', 'repo', 'clone', 'round', 'state', 'work', 'rules',
                'required_live_commit', 'security_reader'}
    if not isinstance(data, dict) or not required <= data.keys() or data.keys() - required - {'publishing', 'event_argv'}:
        refuse('invalid configuration fields')
    if type(data['schema']) is not int or data['schema'] != 1:
        refuse('invalid configuration schema')
    for key in required - {'schema'}:
        value = data[key]
        if not isinstance(value, str) or not value or any(c in value for c in '\x00\n\r'):
            refuse('invalid configuration field ' + key)
    for key in ('clone', 'round', 'state', 'work', 'rules'):
        if not Path(data[key]).is_absolute():
            refuse('absolute path required for ' + key)
    if not re.fullmatch(r'[\w.-]+/[\w.-]+', data['repo']) or not SHA.fullmatch(data['required_live_commit']):
        refuse('invalid repository or required_live_commit')
    if not re.fullmatch(r'[\w.-]+', data['security_reader']):
        refuse('invalid security_reader')
    return data


def command(*args, cwd=None, env=None, guard=None, log=None):
    if guard:
        guard()
    child = subprocess.Popen([str(a) for a in args], cwd=cwd, env=env,
                             stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                             stderr=subprocess.PIPE, text=True, start_new_session=True)
    deadline = time.monotonic() + 7200
    try:
        while True:
            if guard:
                guard()
            if time.monotonic() >= deadline:
                refuse('command timed out')
            try:
                out, err = child.communicate(timeout=0.2)
                break
            except subprocess.TimeoutExpired:
                continue
    except BaseException:
        try:
            os.killpg(child.pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
        try:
            child.communicate(timeout=5)
        except subprocess.TimeoutExpired:
            try:
                os.killpg(child.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            child.communicate()
        raise
    if log:
        Path(log).write_text(out + '\n' + err)
    if child.returncode:
        refuse(Path(str(args[0])).name + ' failed, exit ' + str(child.returncode))
    return out.strip()


def git(clone, *args):
    return command('git', '-c', 'core.fsmonitor=false', *args, cwd=clone)


def full_commit(clone, value):
    if not SHA.fullmatch(value):
        refuse('full commit SHA required')
    if git(clone, 'rev-parse', '--verify', value + '^{commit}') != value:
        refuse('commit does not resolve exactly')
    return value


def ancestor(clone, old, new):
    git(clone, 'merge-base', '--is-ancestor', old, new)


def pages(endpoint):
    data = json.loads(command('gh', 'api', '--paginate', '--slurp', endpoint))
    if not isinstance(data, list) or any(not isinstance(page, list) for page in data):
        refuse('incomplete provider metadata')
    return [item for page in data for item in page]


def digest(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def seal(cfg):
    try:
        data = read_json(Path(cfg['state']) / 'PUBLIC-CHECK-PASS')
        if set(data) != {'schema', 'source_head', 'config_sha256', 'rules_sha256', 'files'} or type(data['schema']) is not int or data['schema'] != 1:
            refuse('invalid seal fields')
        if not SHA.fullmatch(data['source_head']) or set(data['files']) != set(PAYLOAD):
            refuse('invalid seal inventory')
        if data['config_sha256'] != digest(os.environ['BETA_CONFIG']) or data['rules_sha256'] != digest(cfg['rules']):
            refuse('configuration or rules changed')
        for name in PAYLOAD:
            path = CODE / name
            if path.is_symlink() or data['files'][name] != digest(path):
                refuse('payload changed')
            committed = subprocess.run(['git', 'show', data['source_head'] + ':scripts/ops/' + name],
                                       cwd=cfg['clone'], capture_output=True, check=True).stdout
            if hashlib.sha256(committed).hexdigest() != data['files'][name]:
                refuse('payload does not match the named source commit')
        return data
    except (ValueError, OSError, KeyError, TypeError, subprocess.SubprocessError):
        refuse('PUBLIC-CHECK-PASS absent, invalid or stale')
