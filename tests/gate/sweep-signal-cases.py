#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
"""Cancel real scanner processes with blocked Git reads on synthetic history."""
import json
import os
from pathlib import Path
import shutil
import shlex
import signal
import subprocess
import sys
import tempfile
import time
import unittest

GATE = Path(sys.argv.pop(1)).resolve() if len(sys.argv) > 1 else Path(__file__).resolve().parents[2] / "scripts/gate"


def running(pid):
    result = subprocess.run(["ps", "-o", "stat=", "-p", str(pid)],
                            capture_output=True, text=True, check=False)
    return result.returncode == 0 and bool(result.stdout.strip()) and not result.stdout.strip().startswith("Z")


# How long a case waits for the processes it watches to stop. The blocked Git
# read and its helper sleep for BLOCKED seconds from the moment they are ready,
# and a case waits at most twice SETTLE after that (the scanner's exit, then the
# group's), so a stop it sees is the cancellation's and never their own end;
# the unrelated process, started before them, sleeps as long. A fixed 5 s
# failed under the M5 runner's load while passing alone (#3680); the bound is
# now tied to the blocked work instead.
BLOCKED = 60
SETTLE = 20
assert 2 * SETTLE < BLOCKED


def wait_for(predicate, seconds=SETTLE):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        if predicate():
            return True
        time.sleep(0.02)
    return predicate()


class SweepSignalCases(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="sweep-signal-")
        self.addCleanup(self.temp.cleanup)
        self.repo = Path(self.temp.name)
        self.real_git = shutil.which("git")
        for args in [("init", "-q"), ("config", "user.name", "Synthetic Gate Test"),
                     ("config", "user.email", "gate-test@example.invalid")]:
            self.git(*args)
        (self.repo / "note.txt").write_text("neutral fixture\n")
        self.git("add", "note.txt")
        self.git("-c", "commit.gpgsign=false", "commit", "-qm", "synthetic fixture")
        (self.repo / "note.txt").write_text("changed neutral fixture\n")
        self.git("add", "note.txt")
        self.terms = self.repo / "terms.txt"
        self.terms.write_text("zqsyntheticneedle\n")
        self.bin = self.repo / "bin"
        self.bin.mkdir()
        shim = self.bin / "git"
        shim.write_text(f'''#!{sys.executable}
import json, os, pathlib, subprocess, sys, time
args = sys.argv[1:]
if args[:2] == ["--no-replace-objects", os.environ["BLOCK_GIT_OP"]]:
    helper = subprocess.Popen([sys.executable, "-c", "import time; time.sleep({BLOCKED})"])
    pathlib.Path(os.environ["BLOCK_READY"]).write_text(json.dumps([os.getpid(), helper.pid, os.getppid()]))
    time.sleep({BLOCKED})
os.execv({self.real_git!r}, [{self.real_git!r}, *args])
''')
        shim.chmod(0o755)

    def git(self, *args):
        subprocess.run([self.real_git, *args], cwd=self.repo, check=True, capture_output=True)

    def commit_signed(self, message):
        """Signed as real ones are, with a key of the fixture's own: the hook refuses an unsigned one."""
        key = self.repo / ".git/signing-key"
        subprocess.run(["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f", str(key)],
                       check=True, capture_output=True)
        self.git("-c", "gpg.format=ssh", "-c", "gpg.ssh.program=ssh-keygen", "-c", "user.signingkey=" + str(key),
                 "-c", "commit.gpgsign=true", "commit", "-qm", message)

    def cancel_scan(self, mode, operation, signum, push=False, during_spawn=False):
        ready = self.repo / "ready.json"
        ready.unlink(missing_ok=True)
        env = dict(os.environ, PATH=str(self.bin) + os.pathsep + os.environ["PATH"],
                   HUB_GATE_REPO=str(self.repo), HUB_GATE_TERMS=str(self.terms),
                   HUB_GATE_LITERAL_HISTORY_RECEIPT="", HUB_GATE_GIT_TIMEOUT="30",
                   BLOCK_GIT_OP=operation, BLOCK_READY=str(ready))
        for name in ["HUB_GATE_CMD", "HUB_PUBLIC_CONTENT_CMD"]:
            env.pop(name, None)
        unrelated = subprocess.Popen([sys.executable, "-c", f"import time; time.sleep({BLOCKED})"],
                                     stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                     start_new_session=True)
        command = [self.real_git, "push", "origin", "HEAD:refs/heads/proof"] if push else [
            sys.executable, str(GATE / "sweep.py"), *mode]
        if during_spawn:
            # Deliver SIGTERM after a real child starts but before Popen returns
            # to run_git, so the startup boundary is deterministic.
            wrapper = '''import os, pathlib, runpy, signal, subprocess, sys, time
original = subprocess.Popen
def spawn(args, *rest, **kwargs):
    process = original(args, *rest, **kwargs)
    if args[:2] == ["git", "--no-replace-objects"] and args[2] == os.environ["BLOCK_GIT_OP"]:
        end = time.monotonic() + 10
        ready = pathlib.Path(os.environ["BLOCK_READY"])
        while not ready.with_suffix(".release").exists() and time.monotonic() < end:
            time.sleep(0.01)
        os.kill(os.getpid(), signal.SIGTERM)
    return process
subprocess.Popen = spawn
path = sys.argv.pop(1)
sys.path.insert(0, str(pathlib.Path(path).parent))
runpy.run_path(path, run_name="__main__")
'''
            command = [sys.executable, "-c", wrapper, str(GATE / "sweep.py"), *mode]
        proc = subprocess.Popen(command,
                                cwd=self.repo, env=env, stdout=subprocess.PIPE,
                                stderr=subprocess.PIPE, text=True, start_new_session=True)
        owned = []
        try:
            self.assertTrue(wait_for(lambda: ready.exists() and ready.stat().st_size > 0, 10),
                            "scanner never reached the synthetic blocked Git read")
            git_pid, helper_pid, scanner_pid = json.loads(ready.read_text())
            owned = [git_pid, helper_pid]
            self.assertTrue(all(running(pid) for pid in owned))
            self.assertEqual(os.getpgid(owned[0]), owned[0])
            self.assertEqual(os.getpgid(owned[1]), owned[0])
            if not during_spawn:
                os.kill(scanner_pid, signum)
            else:
                ready.with_suffix(".release").touch()
            proc.wait(timeout=SETTLE)
            stopped = wait_for(lambda: all(not running(pid) for pid in owned))
            unrelated_running = unrelated.poll() is None
        finally:
            # The unpatched scanner leaves its separately owned group behind.
            # Reclaim only the PIDs started by this fixture, including on red.
            if owned and any(running(pid) for pid in owned):
                os.killpg(owned[0], signal.SIGKILL)
            if proc.poll() is None:
                proc.kill()
            stdout, stderr = proc.communicate(timeout=SETTLE)
            unrelated.terminate()
            unrelated.wait(timeout=SETTLE)
            if sys.exc_info()[1] is not None:
                sys.exc_info()[1].add_note(stdout + stderr)
        self.assertTrue(stopped, f"owned Git process survives {signal.Signals(signum).name}")
        self.assertTrue(unrelated_running, "cancellation stopped an unrelated process")
        self.assertNotEqual(proc.returncode, 0)
        if not push and signum == signal.SIGTERM:
            self.assertEqual(proc.returncode, 143, stdout + stderr)
        self.assertNotIn("gate: clean", stdout + stderr)
        self.assertFalse((self.repo / ".git/gate-passed").exists())
        self.assertFalse((self.repo / ".git/gate-public-passed").exists())
        if push:
            self.assertEqual(proc.returncode, 1, stdout + stderr)
            self.assertIn("Refusing the push", stdout + stderr)
            result = subprocess.run([self.real_git, "--git-dir=" + str(self.repo / "remote.git"),
                                     "show-ref"], capture_output=True)
            self.assertEqual(result.returncode, 1, "cancelled push published a ref")

    def test_sigterm_stops_the_owned_git_group_in_each_scan_mode(self):
        for mode, operation in [(["--range", "HEAD"], "rev-list"),
                                (["--literal", "HEAD"], "cat-file"),
                                (["--staged"], "show")]:
            with self.subTest(mode=mode):
                self.cancel_scan(mode, operation, signal.SIGTERM)

    def test_ctrl_c_still_stops_the_owned_git_group(self):
        self.cancel_scan(["--range", "HEAD"], "rev-list", signal.SIGINT)

    def test_sigterm_during_git_startup_still_cleans_up_the_child(self):
        self.cancel_scan(["--range", "HEAD"], "rev-list", signal.SIGTERM, during_spawn=True)

    def test_sigterm_refuses_a_real_push_without_publishing_or_writing_receipts(self):
        root = Path(__file__).resolve().parents[2]
        shutil.copytree(GATE.parent, self.repo / "scripts")
        canaries = self.repo / "tests/gate"
        canaries.mkdir(parents=True)
        for name in ["canary.txt", "shape-canary.txt"]:
            shutil.copyfile(root / "tests/gate" / name, canaries / name)
        shutil.copyfile(root / ".gitleaks.toml", self.repo / ".gitleaks.toml")
        self.git("update-ref", "refs/remotes/origin/main", "HEAD")
        self.git("add", "scripts", "tests", ".gitleaks.toml")
        self.commit_signed("synthetic scanners")
        self.git("init", "-q", "--bare", str(self.repo / "remote.git"))
        self.git("remote", "add", "origin", str(self.repo / "remote.git"))
        hook = self.repo / ".git/hooks/pre-push"
        hook.write_text(f'#!/bin/sh\nPATH={shlex.quote(str(self.bin))}:"$PATH"\nexport PATH\n'
                        f'exec sh -e {shlex.quote(str(root / ".husky/pre-push"))} "$@"\n')
        hook.chmod(0o755)
        self.cancel_scan([], "rev-list", signal.SIGTERM, push=True)


if __name__ == "__main__":
    unittest.main(verbosity=2)
