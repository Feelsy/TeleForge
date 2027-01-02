"""Tests for tools/teleforge_security_scan.py. Standard library only."""

import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TOOL = ROOT / "tools" / "teleforge_security_scan.py"


def make_project(root: Path, pkg=None, lock=None, files=None):
    root.mkdir(parents=True, exist_ok=True)
    pkg = pkg or {"name": "demo", "version": "1.0.0", "dependencies": {"left-pad": "^1.3.0"}}
    (root / "package.json").write_text(json.dumps(pkg, indent=2), encoding="utf-8")
    if lock is None:
        lock = {
            "name": pkg.get("name", "demo"),
            "version": pkg.get("version", "1.0.0"),
            "lockfileVersion": 3,
            "packages": {
                "": {
                    "name": pkg.get("name", "demo"),
                    "version": pkg.get("version", "1.0.0"),
                    "dependencies": dict(pkg.get("dependencies") or {}),
                },
                "node_modules/left-pad": {
                    "version": "1.3.0",
                    "resolved": "https://registry.npmjs.org/left-pad/-/left-pad-1.3.0.tgz",
                    "integrity": "sha512-test",
                },
            },
        }
    if lock is not False:
        (root / "package-lock.json").write_text(json.dumps(lock, indent=2), encoding="utf-8")
    for rel, text in (files or {}).items():
        path = root / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8")


def run_scan(root: Path, *extra):
    proc = subprocess.run(
        [sys.executable, str(TOOL), "--root", str(root), "--json", *extra],
        capture_output=True, text=True, timeout=30,
    )
    try:
        data = json.loads(proc.stdout)
    except ValueError:
        data = None
    return proc, data


class SecurityScanTests(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="tf-security-scan-"))

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_clean_project_passes(self):
        make_project(self.tmp, files={"app.js": "const message = 'hello';\n"})
        proc, data = run_scan(self.tmp, "--strict")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertEqual(data["summary"], {"errors": 0, "warnings": 0})

    def test_finds_secrets_in_app_code(self):
        make_project(self.tmp, files={
            "app.js": "\n".join([
                "const aws = '" + "AKIA" + "ABCDEFGHIJKLMNOP" + "';",
                "const bot = '" + "123456789:" + "A" * 35 + "';",
                "const builder = '" + "tf_" + "a" * 40 + "';",
                "const password = '" + "SuperSecretValue123!" + "';",
            ]) + "\n",
            "README.md": "-----BEGIN " + "PRIVATE KEY-----\n",
        })
        proc, data = run_scan(self.tmp, "--strict")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        rules = {item["rule"] for item in data["findings"]}
        for expected in ("aws-access-key", "telegram-bot-token", "builder-token", "hardcoded-secret", "private-key"):
            self.assertIn(expected, rules)
        self.assertTrue(any(item["path"] == "app.js" and item["line"] == 4 for item in data["findings"]))

    def test_tests_folder_and_placeholders_are_not_flagged(self):
        make_project(self.tmp, files={
            "tests/sample.test.js": "const password = 'SuperSecretValue123!';\n",
            "app.js": "const token = 'your-example-token';\nconst secret = 'placeholder-value';\n",
        })
        proc, data = run_scan(self.tmp, "--strict")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertEqual(data["findings"], [])

    def test_detects_package_version_mismatch(self):
        pkg = {"name": "demo", "version": "1.0.1", "dependencies": {"left-pad": "^1.3.0"}}
        lock = {
            "name": "demo", "version": "1.0.0", "lockfileVersion": 3,
            "packages": {
                "": {"name": "demo", "version": "1.0.0", "dependencies": {"left-pad": "^1.3.0"}},
                "node_modules/left-pad": {"version": "1.3.0", "resolved": "https://registry.npmjs.org/left-pad/-/left-pad-1.3.0.tgz"},
            },
        }
        make_project(self.tmp, pkg=pkg, lock=lock)
        proc, data = run_scan(self.tmp, "--strict")
        self.assertEqual(proc.returncode, 1)
        rules = {item["rule"] for item in data["findings"]}
        self.assertIn("lockfile-version", rules)

    def test_detects_dependency_range_mismatch(self):
        make_project(self.tmp)
        pkg_path = self.tmp / "package.json"
        pkg = json.loads(pkg_path.read_text(encoding="utf-8"))
        pkg["dependencies"]["left-pad"] = "^2.0.0"
        pkg_path.write_text(json.dumps(pkg), encoding="utf-8")
        proc, data = run_scan(self.tmp, "--strict")
        self.assertEqual(proc.returncode, 1)
        rules = {item["rule"] for item in data["findings"]}
        self.assertIn("lockfile-dependency-range", rules)

    def test_detects_locked_version_not_matching_range(self):
        lock = {
            "name": "demo", "version": "1.0.0", "lockfileVersion": 3,
            "packages": {
                "": {"name": "demo", "version": "1.0.0", "dependencies": {"left-pad": "^1.3.0"}},
                "node_modules/left-pad": {"version": "2.0.0", "resolved": "https://registry.npmjs.org/left-pad/-/left-pad-2.0.0.tgz"},
            },
        }
        make_project(self.tmp, lock=lock)
        proc, data = run_scan(self.tmp, "--strict")
        self.assertEqual(proc.returncode, 1)
        rules = {item["rule"] for item in data["findings"]}
        self.assertIn("lockfile-package-version", rules)

    def test_detects_non_https_resolved_url(self):
        lock = {
            "name": "demo", "version": "1.0.0", "lockfileVersion": 3,
            "packages": {
                "": {"name": "demo", "version": "1.0.0", "dependencies": {"left-pad": "^1.3.0"}},
                "node_modules/left-pad": {"version": "1.3.0", "resolved": "http://registry.npmjs.org/left-pad/-/left-pad-1.3.0.tgz"},
            },
        }
        make_project(self.tmp, lock=lock)
        proc, data = run_scan(self.tmp, "--strict")
        self.assertEqual(proc.returncode, 1)
        self.assertTrue(any(item["rule"] == "lockfile-url" for item in data["findings"]))

    def test_detects_missing_lockfile(self):
        make_project(self.tmp, lock=False)
        proc, data = run_scan(self.tmp)
        self.assertEqual(proc.returncode, 1)
        self.assertTrue(any(item["rule"] == "lockfile-missing" for item in data["findings"]))

    def test_missing_project_root_returns_read_error(self):
        proc, data = run_scan(self.tmp / "missing")
        self.assertEqual(proc.returncode, 2)
        self.assertFalse(data["ok"])

    @unittest.skipUnless(shutil.which("git"), "git is not installed")
    def test_detects_tracked_env_file(self):
        make_project(self.tmp)
        subprocess.run(["git", "-C", str(self.tmp), "init", "-q"], check=True, timeout=20)
        subprocess.run(["git", "-C", str(self.tmp), "config", "user.email", "test@example.com"], check=True, timeout=20)
        subprocess.run(["git", "-C", str(self.tmp), "config", "user.name", "Test"], check=True, timeout=20)
        (self.tmp / ".env").write_text("SECRET=abc\n", encoding="utf-8")
        (self.tmp / ".env.example").write_text("SECRET=your-example-value\n", encoding="utf-8")
        subprocess.run(["git", "-C", str(self.tmp), "add", ".env", ".env.example"], check=True, timeout=20)
        proc, data = run_scan(self.tmp, "--strict")
        self.assertEqual(proc.returncode, 1)
        env_findings = [item for item in data["findings"] if item["rule"] == "tracked-env"]
        self.assertEqual([item["path"] for item in env_findings], [".env"])


if __name__ == "__main__":
    unittest.main()
