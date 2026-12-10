#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
"""Exercise blocked Git reads through the real scanner CLI on synthetic history."""
import os
from pathlib import Path
import shutil
import shlex
import signal
import subprocess
import sys
import tempfile
import unittest

GATE = Path(sys.argv.pop(1)).resolve() if len(sys.argv) > 1 else Path(__file__).resolve().parents[2] / "scripts/gate"


class SweepTimeoutCases(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="sweep-timeout-")
        self.addCleanup(self.temp.cleanup)
        self.repo = Path(self.temp.name)
        self.real_git = shutil.which("git")
        self.git("init", "-q")
        self.git("config", "user.name", "Synthetic Gate Test")
        self.git("config", "user.email", "gate-test@example.invalid")
        (self.repo / "note.txt").write_text("neutral fixture\n")
        self.git("add", "note.txt")
        self.git("-c", "commit.gpgsign=false", "commit", "-qm", "synthetic fixture")
        self.terms = self.repo / "terms.txt"
        self.terms.write_text("zqsyntheticneedle\n")
        self.bin = self.repo / "bin"
        self.bin.mkdir()
        shim = self.bin / "git"
        shim.write_text(f'''#!{sys.executable}
import os, subprocess, sys, time
args = sys.argv[1:]
op = args[1] if args and args[0] == "--no-replace-objects" else args[0]
if args[0] == "--no-replace-objects" and op == os.environ.get("BLOCK_GIT_OP"):
    if os.environ.get("PIPE_CHILD"):
        subprocess.Popen([sys.executable, "-c", "import time; time.sleep(10)"])
        sys.exit(0)
    time.sleep(10)
os.execv({self.real_git!r}, [{self.real_git!r}, *args])
''')
        shim.chmod(0o755)

    def git(self, *args):
        subprocess.run([self.real_git, *args], cwd=self.repo, check=True, capture_output=True)

    def scan(self, args, operation="", child=False, bound="0.2"):
        env = dict(os.environ, PATH=str(self.bin) + os.pathsep + os.environ["PATH"],
                   HUB_GATE_REPO=str(self.repo), HUB_GATE_TERMS=str(self.terms),
                   HUB_GATE_LITERAL_HISTORY_RECEIPT="", HUB_GATE_GIT_TIMEOUT=bound,
                   BLOCK_GIT_OP=operation, PIPE_CHILD="1" if child else "")
        proc = subprocess.Popen([sys.executable, str(GATE / "sweep.py"), *args],
                                cwd=self.repo, env=env, stdout=subprocess.PIPE,
                                stderr=subprocess.PIPE, text=True, start_new_session=True)
        try:
            stdout, stderr = proc.communicate(timeout=3)
        except subprocess.TimeoutExpired:
            os.killpg(proc.pid, signal.SIGKILL)
            proc.communicate()
            self.fail("scanner did not bound its Git read")
        return proc.returncode, stdout + stderr

    def test_range_reads_stop_with_a_named_failure(self):
        for operation in ["rev-list", "diff-tree", "show", "cat-file"]:
            with self.subTest(operation=operation):
                code, output = self.scan(["--range", "HEAD"], operation)
                self.assertEqual(code, 3, output)
                self.assertIn("Git " + operation, output)
                self.assertIn("Git " + operation + " read took longer than", output)
                self.assertTrue((self.repo / "fault-started").exists(),
                                "injected Git stall was never reached: " + output)
                self.assertEqual((self.repo / "fault-started").read_text(), operation)
                self.assertNotIn("gate: clean", output)

    def test_literal_and_staged_reads_are_also_bounded(self):
        for args, operation in [(["--literal", "HEAD"], "cat-file"),
                                (["--staged"], "show")]:
            with self.subTest(args=args):
                # Keep a staged change so --staged reaches its blob read.
                (self.repo / "note.txt").write_text("changed neutral fixture\n")
                self.git("add", "note.txt")
                code, output = self.scan(args, operation)
                self.assertEqual(code, 3, output)
                self.assertIn("Git " + operation + " read took longer than", output)
                self.assertTrue((self.repo / "fault-started").exists(),
                                "injected Git stall was never reached: " + output)
                self.assertEqual((self.repo / "fault-started").read_text(), operation)
                self.assertNotIn("gate: clean", output)

    def test_an_exited_git_with_a_child_holding_its_pipes_is_bounded(self):
        code, output = self.scan(["--range", "HEAD"], "rev-list", child=True)
        self.assertEqual(code, 3, output)
        self.assertIn("Git rev-list read took longer than", output)
        self.assertTrue((self.repo / "pipe-child-started").exists(),
                        "inherited-pipe child never started after its parent exited: " + output)
        self.assertEqual((self.repo / "pipe-child-started").read_text(), "rev-list")

    def test_invalid_timeout_never_disables_the_bound(self):
        for bound in ["0", "-1", "nan", "inf", "bad"]:
            with self.subTest(bound=bound):
                code, output = self.scan(["--range", "HEAD"], bound=bound)
                self.assertEqual(code, 3, output)
                self.assertIn("HUB_GATE_GIT_TIMEOUT", output)
                self.assertNotIn("Traceback", output)

    def test_a_real_first_push_refuses_a_timed_out_scan_without_a_receipt(self):
        root = Path(__file__).resolve().parents[2]
        shutil.copytree(GATE.parent, self.repo / "scripts")
        canaries = self.repo / "tests/gate"
        canaries.mkdir(parents=True)
        for name in ["canary.txt", "shape-canary.txt"]:
            shutil.copyfile(root / "tests/gate" / name, canaries / name)
        shutil.copyfile(root / ".gitleaks.toml", self.repo / ".gitleaks.toml")
        # Only publication inputs, never the shim or private synthetic list.
        self.git("add", "scripts", "tests", ".gitleaks.toml")
        self.git("-c", "commit.gpgsign=false", "commit", "-qm", "synthetic scanners")
        remote = self.repo / "remote.git"
        self.git("init", "-q", "--bare", str(remote))
        self.git("remote", "add", "origin", str(remote))
        hook = self.repo / ".git/hooks/pre-push"
        # Git prepends its own exec directory before invoking a hook.
        hook.write_text(f'#!/bin/sh\nPATH={shlex.quote(str(self.bin))}:"$PATH"\nexport PATH\n'
                        f'exec sh -e {shlex.quote(str(root / ".husky/pre-push"))} "$@"\n')
        hook.chmod(0o755)
        env = dict(os.environ, PATH=str(self.bin) + os.pathsep + os.environ["PATH"],
                   HUB_GATE_TERMS=str(self.terms), HUB_GATE_LITERAL_HISTORY_RECEIPT="",
                   HUB_GATE_GIT_TIMEOUT="0.2", BLOCK_GIT_OP="rev-list", PIPE_CHILD="")
        for name in ["HUB_GATE_CMD", "HUB_PUBLIC_CONTENT_CMD"]:
            env.pop(name, None)
        result = subprocess.run([self.real_git, "push", "origin", "HEAD:refs/heads/proof"],
                                cwd=self.repo, env=env, capture_output=True, text=True, timeout=20)
        output = result.stdout + result.stderr
        self.assertEqual(result.returncode, 1, output)
        self.assertIn("gate: self-test passed", output)
        self.assertIn("Git rev-list read took longer than", output)
        self.assertIn("Refusing the push", output)
        self.assertFalse((self.repo / ".git/gate-passed").exists())
        published = subprocess.run([self.real_git, "--git-dir=" + str(remote), "show-ref"],
                                   capture_output=True)
        self.assertEqual(published.returncode, 1)

    def test_clean_scans_report_the_phase_and_counts(self):
        for mode in ["--range", "--literal"]:
            with self.subTest(mode=mode):
                code, output = self.scan([mode, "HEAD"], bound="2")
                self.assertEqual(code, 0, output)
                self.assertIn("commit(s), 1/1 scanned", output)
                self.assertIn("blob(s), 1/1 scanned", output)
                self.assertIn("gate: clean", output)


if __name__ == "__main__":
    unittest.main(verbosity=2)
