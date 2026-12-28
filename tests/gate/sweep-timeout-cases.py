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
        # Ordinary reads go straight to Git without starting Python each time.
        shim = self.bin / "git"
        fault = self.bin / "fault.py"
        shim.write_text(f'''#!/bin/sh
if [ "$1" = "--no-replace-objects" ] && [ "$2" = "${{BLOCK_GIT_OP:-}}" ]; then
    exec {shlex.quote(sys.executable)} {shlex.quote(str(fault))} "$2"
fi
exec {shlex.quote(self.real_git)} "$@"
''')
        shim.chmod(0o755)
        fault.write_text('''import os, subprocess, sys, time
from pathlib import Path
op = sys.argv[1]
Path(os.environ["FAULT_DIR"], "fault-started").write_text(op)
if os.environ.get("PIPE_CHILD"):
    subprocess.Popen([sys.executable, str(Path(__file__).with_name("pipe-child.py")),
                      str(os.getpid()), op])
    sys.exit(0)
time.sleep(30)
''')
        (self.bin / "pipe-child.py").write_text('''import os, sys, time
from pathlib import Path
# Evidence comes from the pipe holder itself, after Git's shim has exited.
while os.getppid() == int(sys.argv[1]):
    time.sleep(0.01)
Path(os.environ["FAULT_DIR"], "pipe-child-started").write_text(sys.argv[2])
time.sleep(30)
''')

    def fault_environment(self, operation, child=False, bound="2"):
        for name in ["fault-started", "pipe-child-started"]:
            (self.repo / name).unlink(missing_ok=True)
        return dict(os.environ, PATH=str(self.bin) + os.pathsep + os.environ["PATH"],
                    HUB_GATE_REPO=str(self.repo), HUB_GATE_TERMS=str(self.terms),
                    HUB_GATE_LITERAL_HISTORY_RECEIPT="", HUB_GATE_GIT_TIMEOUT=bound,
                    BLOCK_GIT_OP=operation, PIPE_CHILD="1" if child else "",
                    FAULT_DIR=str(self.repo))

    def assert_injected_timeout(self, code, output, operation):
        self.assertTrue((self.repo / "fault-started").exists(),
                        "injected Git stall was never reached; check slow startup: " + output)
        self.assertEqual((self.repo / "fault-started").read_text(), operation)
        self.assertEqual(code, 3, output)
        self.assertIn("Git " + operation + " read took longer than", output)
        self.assertNotIn("gate: clean", output)

    def git(self, *args):
        subprocess.run([self.real_git, *args], cwd=self.repo, check=True, capture_output=True)

    def commit_signed(self, message):
        """Signed as real ones are, with a key of the fixture's own: the hook refuses an unsigned one."""
        key = self.repo / ".git/signing-key"
        subprocess.run(["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f", str(key)],
                       check=True, capture_output=True)
        self.git("-c", "gpg.format=ssh", "-c", "gpg.ssh.program=ssh-keygen", "-c", "user.signingkey=" + str(key),
                 "-c", "commit.gpgsign=true", "commit", "-qm", message)

    def scan(self, args, operation="", child=False, bound="2"):
        env = self.fault_environment(operation, child, bound)
        proc = subprocess.Popen([sys.executable, str(GATE / "sweep.py"), *args],
                                cwd=self.repo, env=env, stdout=subprocess.PIPE,
                                stderr=subprocess.PIPE, text=True, start_new_session=True)
        try:
            stdout, stderr = proc.communicate(timeout=15)
        except subprocess.TimeoutExpired:
            os.killpg(proc.pid, signal.SIGKILL)
            proc.communicate()
            self.fail("scanner did not bound its Git read")
        return proc.returncode, stdout + stderr

    def test_range_reads_stop_with_a_named_failure(self):
        for operation in ["rev-list", "diff-tree", "show", "cat-file"]:
            with self.subTest(operation=operation):
                code, output = self.scan(["--range", "HEAD"], operation)
                self.assert_injected_timeout(code, output, operation)

    def test_literal_and_staged_reads_are_also_bounded(self):
        for args, operation in [(["--literal", "HEAD"], "cat-file"),
                                (["--staged"], "show")]:
            with self.subTest(args=args):
                # Keep a staged change so --staged reaches its blob read.
                (self.repo / "note.txt").write_text("changed neutral fixture\n")
                self.git("add", "note.txt")
                code, output = self.scan(args, operation)
                self.assert_injected_timeout(code, output, operation)

    def test_an_exited_git_with_a_child_holding_its_pipes_is_bounded(self):
        code, output = self.scan(["--range", "HEAD"], "rev-list", child=True)
        self.assert_injected_timeout(code, output, "rev-list")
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
        remote = self.repo / "remote.git"
        self.git("init", "-q", "--bare", str(remote))
        self.git("remote", "add", "origin", str(remote))
        self.git("push", "origin", "HEAD:refs/heads/main")
        shutil.copytree(GATE.parent, self.repo / "scripts")
        canaries = self.repo / "tests/gate"
        canaries.mkdir(parents=True)
        for name in ["canary.txt", "shape-canary.txt"]:
            shutil.copyfile(root / "tests/gate" / name, canaries / name)
        shutil.copyfile(root / ".gitleaks.toml", self.repo / ".gitleaks.toml")
        # Only publication inputs, never the shim or private synthetic list.
        self.git("add", "scripts", "tests", ".gitleaks.toml")
        self.commit_signed("synthetic scanners")
        hook = self.repo / ".git/hooks/pre-push"
        # Git prepends its own exec directory before invoking a hook.
        hook.write_text(f'#!/bin/sh\nPATH={shlex.quote(str(self.bin))}:"$PATH"\nexport PATH\n'
                        f'exec sh -e {shlex.quote(str(root / ".husky/pre-push"))} "$@"\n')
        hook.chmod(0o755)
        env = self.fault_environment("rev-list")
        for name in ["HUB_GATE_CMD", "HUB_PUBLIC_CONTENT_CMD"]:
            env.pop(name, None)
        result = subprocess.run([self.real_git, "push", "origin", "HEAD:refs/heads/main"],
                                cwd=self.repo, env=env, capture_output=True, text=True, timeout=60)
        output = result.stdout + result.stderr
        self.assertTrue((self.repo / "fault-started").exists(),
                        "push never reached the injected Git stall: " + output)
        self.assertEqual((self.repo / "fault-started").read_text(), "rev-list")
        self.assertEqual(result.returncode, 1, output)
        self.assertIn("gate: self-test passed", output)
        self.assertIn("Git rev-list read took longer than", output)
        self.assertIn("Refusing the push", output)
        self.assertFalse((self.repo / ".git/gate-passed").exists())
        published = subprocess.run([self.real_git, "--git-dir=" + str(remote), "show-ref",
                                    "--verify", "--quiet", "refs/heads/proof"],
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
