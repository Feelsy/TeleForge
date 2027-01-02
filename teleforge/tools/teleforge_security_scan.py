#!/usr/bin/env python3
"""Security scan for TeleForge.

Checks project text files for common secrets, checks package-lock.json against
package.json, verifies lockfile download URLs use HTTPS, and reports tracked
environment files. Uses only the Python standard library.

Usage:
    python3 tools/teleforge_security_scan.py [--root PATH] [--json] [--strict]

Exit codes:
    0  no errors (and no warnings with --strict)
    1  one or more findings
    2  the project root or a required file could not be read
"""

import argparse
import json
import os
import re
import subprocess
import sys
from pathlib import Path
from urllib.parse import urlparse

TEXT_EXTENSIONS = {
    ".js", ".mjs", ".cjs", ".py", ".json", ".md", ".yml", ".yaml",
    ".html", ".css", ".txt", ".xml", ".svg", ".toml", ".ini", ".sh", ".cfg",
}
SKIP_DIRS = {
    ".git", "node_modules", "tests", "__pycache__", "data", "uploads",
    "media", "backups", ".venv", "venv", "dist", "build", ".preview",
}
SKIP_FILES = {
    "package-lock.json",
    "tools/teleforge_security_scan.py",
}
SAFE_ENV_NAMES = {".env.example", ".env.sample", ".env.template"}

SECRET_RULES = [
    ("private-key", re.compile(r"-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----")),
    ("aws-access-key", re.compile(r"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b")),
    ("telegram-bot-token", re.compile(r"\b\d{8,10}:[A-Za-z0-9_-]{35}\b")),
    ("builder-token", re.compile(r"\btf_[0-9a-f]{32,}\b")),
    ("github-token", re.compile(r"\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36}\b")),
    ("github-fine-token", re.compile(r"\bgithub_pat_[A-Za-z0-9_]{20,}\b")),
]
GENERIC_SECRET = re.compile(
    r"""(?ix)
    (?:^|[^A-Za-z0-9_-])
    ["']?
    ((?:[A-Za-z_][A-Za-z0-9_-]*)?
        (?:password|passwd|secret|token|api[_-]?key|apikey|private[_-]?key|access[_-]?key)
    )
    (?![A-Za-z0-9_-])
    ["']?
    \s*(?::|=(?!=)|:=)\s*
    (["'`])([^"'`\r\n]{8,})\2
    """
)
PLACEHOLDER_HINTS = (
    "example", "placeholder", "changeme", "change-me", "your-", "your_",
    "dummy", "sample", "fake", "not-a", "replace", "todo", "xxxx", "****",
    "......", "…", "{{", "}}", "process.env", "import.meta", "undefined",
    "null", "true", "false", "required", "missing", "invalid", "none",
    "secret-value", "token-here",
)


def is_placeholder(value: str) -> bool:
    low = value.strip().lower()
    if len(low) < 8:
        return True
    if any(ch.isspace() for ch in value):
        return True
    if low in ("new-password", "current-password", "one-time-code"):
        return True
    if "&lt;" in low or low.startswith(("&", "[", "$", "<", "{", "/", "#")):
        return True
    if any(hint in low for hint in PLACEHOLDER_HINTS):
        return True
    return False


def display_path(path: Path, base: Path) -> str:
    try:
        return str(path.resolve().relative_to(base.resolve()))
    except ValueError:
        return str(path)


def git_root(start: Path):
    try:
        proc = subprocess.run(
            ["git", "-C", str(start), "rev-parse", "--show-toplevel"],
            capture_output=True, text=True, timeout=10,
        )
        if proc.returncode == 0 and proc.stdout.strip():
            return Path(proc.stdout.strip())
    except (OSError, subprocess.SubprocessError):
        pass
    return None


def resolve_project_root(raw_root: str):
    root = Path(raw_root).expanduser().resolve()
    if not root.is_dir():
        return None, None, "Project root does not exist: %s" % root
    if (root / "teleforge" / "package.json").is_file():
        repo_root = root
        project_root = root / "teleforge"
    elif (root / "package.json").is_file():
        project_root = root
        repo_root = root
    else:
        return None, None, "package.json not found under %s" % root
    found_git = git_root(project_root)
    if found_git and (root == found_git or root == project_root or found_git in project_root.parents or project_root == found_git):
        repo_root = found_git
    elif found_git and root == project_root:
        # A --root pointing at a subfolder of a git worktree: use the worktree top.
        repo_root = found_git
    else:
        repo_root = root if root == project_root and (root / "teleforge").is_dir() else (root if root != project_root else project_root)
    return project_root, repo_root, None


def iter_scan_files(project_root: Path, repo_root: Path):
    files = []
    skip_self = (project_root / "tools" / "teleforge_security_scan.py").resolve()
    for current, dirs, names in os.walk(project_root):
        dirs[:] = sorted(d for d in dirs if d not in SKIP_DIRS)
        cur = Path(current)
        for name in sorted(names):
            path = cur / name
            if path.resolve() == skip_self:
                continue
            rel = display_path(path, project_root)
            if rel in SKIP_FILES:
                continue
            if name.startswith(".") and name not in (".github",):
                continue
            if name.lower() == "package-lock.json":
                continue
            suffix = path.suffix.lower()
            if suffix in TEXT_EXTENSIONS or name.lower() in ("readme.md", "license", "makefile", "dockerfile"):
                files.append(path)
    # Also scan the repository root README and CI workflows.
    for extra in [repo_root / "README.md", repo_root / ".github" / "workflows"]:
        if extra.is_file():
            files.append(extra)
        elif extra.is_dir():
            for path in sorted(extra.rglob("*")):
                if path.is_file() and path.suffix.lower() in (".yml", ".yaml"):
                    files.append(path)
    # Deduplicate while keeping order.
    seen = set()
    unique = []
    for path in files:
        key = path.resolve()
        if key not in seen:
            seen.add(key)
            unique.append(path)
    return unique


def scan_text_file(path: Path, repo_root: Path, findings: list, read_errors: list):
    rel = display_path(path, repo_root)
    try:
        text = path.read_text(encoding="utf-8", errors="replace")
    except OSError as exc:
        read_errors.append("%s: %s" % (rel, exc))
        return
    for number, line in enumerate(text.splitlines(), start=1):
        for rule, pattern in SECRET_RULES:
            if pattern.search(line):
                findings.append({
                    "severity": "error", "rule": rule, "path": rel, "line": number,
                    "message": "Possible %s found in source" % rule.replace("-", " "),
                })
        match = GENERIC_SECRET.search(line)
        if match:
            key, _quote, value = match.group(1), match.group(2), match.group(3)
            if value.strip().lower() == key.strip().lower():
                match = None
            elif not is_placeholder(value):
                findings.append({
                    "severity": "error", "rule": "hardcoded-secret", "path": rel, "line": number,
                    "message": "Possible hardcoded value for %s" % key,
                })


def parse_version(value: str):
    value = str(value or "").strip().lstrip("v=").split("+", 1)[0]
    if "-" in value:
        value = value.split("-", 1)[0]
    parts = value.split(".")
    if not parts or not all(part.isdigit() for part in parts[:1]):
        return None
    nums = []
    for part in parts[:3]:
        if not part.isdigit():
            return None
        nums.append(int(part))
    while len(nums) < 3:
        nums.append(0)
    return tuple(nums)


def satisfies_simple(version: str, spec: str) -> bool:
    """Best-effort semver check for common npm ranges. Unknown ranges pass."""
    ver = parse_version(version)
    if ver is None:
        return True
    spec = str(spec or "").strip()
    if not spec or spec in ("*", "latest", "next"):
        return True
    if spec.startswith(("workspace:", "file:", "link:", "portal:", "git", "http:", "https:", "npm:")):
        return True
    for clause in spec.split("||"):
        tokens = [tok for tok in clause.strip().split() if tok]
        if not tokens:
            continue
        ok = True
        for tok in tokens:
            operator = ""
            for candidate in (">=", "<=", ">", "<", "^", "~", "="):
                if tok.startswith(candidate):
                    operator = candidate
                    tok = tok[len(candidate):]
                    break
            target = parse_version(tok)
            if target is None:
                continue
            if operator == "^":
                if ver < target or ver[0] != target[0]:
                    ok = False
                elif target[0] == 0 and target[1] == 0 and ver[2] != target[2]:
                    ok = False
                elif target[0] == 0 and ver[1] != target[1]:
                    ok = False
            elif operator == "~":
                if ver < target or ver[:2] != target[:2]:
                    ok = False
            elif operator == ">=":
                if ver < target:
                    ok = False
            elif operator == "<=":
                if ver > target:
                    ok = False
            elif operator == ">":
                if ver <= target:
                    ok = False
            elif operator == "<":
                if ver >= target:
                    ok = False
            else:
                if ver != target:
                    ok = False
        if ok:
            return True
    return False


def check_package_lock(project_root: Path, repo_root: Path, findings: list, read_errors: list):
    pkg_path = project_root / "package.json"
    lock_path = project_root / "package-lock.json"
    try:
        pkg = json.loads(pkg_path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        read_errors.append("%s: %s" % (display_path(pkg_path, repo_root), exc))
        return
    if not isinstance(pkg, dict):
        read_errors.append("%s: package.json is not an object" % display_path(pkg_path, repo_root))
        return
    pkg_rel = display_path(pkg_path, repo_root)
    if not lock_path.is_file():
        findings.append({
            "severity": "error", "rule": "lockfile-missing", "path": display_path(lock_path, repo_root), "line": 1,
            "message": "package-lock.json is missing",
        })
        return
    try:
        lock = json.loads(lock_path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        findings.append({
            "severity": "error", "rule": "lockfile-invalid", "path": display_path(lock_path, repo_root), "line": 1,
            "message": "package-lock.json cannot be read as JSON: %s" % exc,
        })
        return
    lock_rel = display_path(lock_path, repo_root)
    if not isinstance(lock, dict):
        findings.append({
            "severity": "error", "rule": "lockfile-invalid", "path": lock_rel, "line": 1,
            "message": "package-lock.json is not an object",
        })
        return

    def add(rule, message, path=lock_rel, line=1):
        findings.append({"severity": "error", "rule": rule, "path": path, "line": line, "message": message})

    if lock.get("name") != pkg.get("name"):
        add("lockfile-name", "package-lock.json name %r does not match package.json name %r" % (lock.get("name"), pkg.get("name")))
    if lock.get("version") != pkg.get("version"):
        add("lockfile-version", "package-lock.json version %r does not match package.json version %r" % (lock.get("version"), pkg.get("version")))

    lock_version = lock.get("lockfileVersion")
    packages = lock.get("packages")
    group_names = ("dependencies", "devDependencies", "optionalDependencies", "peerDependencies")
    if isinstance(packages, dict):
        root_pkg = packages.get("") if isinstance(packages.get(""), dict) else {}
        if root_pkg.get("name") is not None and root_pkg.get("name") != pkg.get("name"):
            add("lockfile-name", "lockfile root package name %r does not match package.json name %r" % (root_pkg.get("name"), pkg.get("name")))
        if root_pkg.get("version") is not None and root_pkg.get("version") != pkg.get("version"):
            add("lockfile-version", "lockfile root package version %r does not match package.json version %r" % (root_pkg.get("version"), pkg.get("version")))
        for group in group_names:
            expected = pkg.get(group) if isinstance(pkg.get(group), dict) else {}
            actual = root_pkg.get(group) if isinstance(root_pkg.get(group), dict) else {}
            for name in sorted(set(expected) | set(actual)):
                if name not in actual:
                    add("lockfile-dependency-missing", "%s %s is in package.json but not in the lockfile root" % (group, name))
                elif name not in expected:
                    add("lockfile-dependency-extra", "%s %s is in the lockfile root but not in package.json" % (group, name))
                elif expected[name] != actual[name]:
                    add("lockfile-dependency-range", "%s %s range %r does not match package-lock.json range %r" % (group, name, expected[name], actual[name]))
                entry = packages.get("node_modules/" + name)
                if name in expected and not isinstance(entry, dict):
                    add("lockfile-package-missing", "No lockfile entry for direct dependency node_modules/%s" % name)
                elif name in expected and isinstance(entry, dict):
                    installed = entry.get("version")
                    if installed and not satisfies_simple(installed, str(expected[name])):
                        add("lockfile-package-version", "Locked %s version %s does not satisfy package.json range %s" % (name, installed, expected[name]))
        # Check every resolved URL in every package entry.
        for key, entry in packages.items():
            if not isinstance(entry, dict):
                continue
            resolved = entry.get("resolved")
            if isinstance(resolved, str) and resolved:
                check_resolved_url(resolved, "packages[%r].resolved" % (key or "."), add)
    else:
        # lockfileVersion 1 layout.
        deps = lock.get("dependencies")
        if not isinstance(deps, dict):
            add("lockfile-invalid", "package-lock.json has no packages or dependencies object")
            deps = {}
        for group in group_names:
            expected = pkg.get(group) if isinstance(pkg.get(group), dict) else {}
            for name in sorted(set(expected) | set(deps)):
                if name not in deps and name in expected:
                    add("lockfile-dependency-missing", "%s %s is in package.json but not in package-lock.json" % (group, name))
        for name, spec in (pkg.get("dependencies") or {}).items() if isinstance(pkg.get("dependencies"), dict) else []:
            entry = deps.get(name)
            if isinstance(entry, dict):
                installed = entry.get("version")
                if installed and not satisfies_simple(installed, str(spec)):
                    add("lockfile-package-version", "Locked %s version %s does not satisfy package.json range %s" % (name, installed, spec))

        def check_tree(tree, prefix=""):
            if not isinstance(tree, dict):
                return
            for name, entry in tree.items():
                if not isinstance(entry, dict):
                    continue
                resolved = entry.get("resolved")
                if isinstance(resolved, str) and resolved:
                    check_resolved_url(resolved, "dependencies[%s%s].resolved" % (prefix, name), add)
                check_tree(entry.get("dependencies"), prefix + name + " > ")
        check_tree(deps)


def check_resolved_url(url: str, where: str, add):
    parsed = urlparse(url)
    if parsed.scheme.lower() != "https":
        add("lockfile-url", "%s uses a non-HTTPS URL: %s" % (where, url))
        return
    if not parsed.hostname:
        add("lockfile-url", "%s has no host: %s" % (where, url))
        return
    if parsed.username or parsed.password:
        add("lockfile-url", "%s contains credentials: %s" % (where, url))
        return
    host = parsed.hostname.lower()
    if host in ("localhost", "127.0.0.1", "::1"):
        add("lockfile-url", "%s points at a local host: %s" % (where, url))


def check_tracked_env(repo_root: Path, findings: list, read_errors: list):
    try:
        proc = subprocess.run(
            ["git", "-C", str(repo_root), "ls-files", "-z"],
            capture_output=True, timeout=15,
        )
    except (OSError, subprocess.SubprocessError):
        return
    if proc.returncode != 0:
        return
    try:
        entries = proc.stdout.decode("utf-8", errors="replace").split("\0")
    except Exception:
        return
    for rel in entries:
        if not rel:
            continue
        name = os.path.basename(rel)
        if (name == ".env" or name.startswith(".env.")) and name not in SAFE_ENV_NAMES:
            findings.append({
                "severity": "error", "rule": "tracked-env", "path": rel, "line": 1,
                "message": "Environment file is tracked in git; remove it and rotate its secrets",
            })


def run_scan(raw_root: str):
    project_root, repo_root, root_error = resolve_project_root(raw_root)
    if root_error:
        return None, [root_error], []
    findings = []
    read_errors = []
    try:
        files = iter_scan_files(project_root, repo_root)
    except OSError as exc:
        return None, ["%s: %s" % (project_root, exc)], []
    for path in files:
        scan_text_file(path, repo_root, findings, read_errors)
    check_package_lock(project_root, repo_root, findings, read_errors)
    check_tracked_env(repo_root, findings, read_errors)
    # Deduplicate findings (same rule/path/line/message).
    seen = set()
    unique = []
    for item in findings:
        key = (item["severity"], item["rule"], item["path"], item["line"], item["message"])
        if key in seen:
            continue
        seen.add(key)
        unique.append(item)
    unique.sort(key=lambda item: (item["path"], item["line"], item["rule"]))
    result = {
        "root": str(repo_root),
        "project": str(project_root),
        "findings": unique,
        "errors": sum(1 for item in unique if item["severity"] == "error"),
        "warnings": sum(1 for item in unique if item["severity"] == "warning"),
    }
    return result, read_errors, []


def main(argv=None):
    parser = argparse.ArgumentParser(description="Scan TeleForge for secrets and lockfile problems.")
    parser.add_argument("--root", default=None, help="Path to the TeleForge project folder or its repo root.")
    parser.add_argument("--json", action="store_true", help="Print a JSON report.")
    parser.add_argument("--strict", action="store_true", help="Treat warnings as failures.")
    args = parser.parse_args(argv)
    default_root = Path(__file__).resolve().parent.parent
    raw_root = args.root if args.root else str(default_root)
    result, read_errors, _ = run_scan(raw_root)

    if result is None:
        if args.json:
            print(json.dumps({"ok": False, "readError": read_errors[0] if read_errors else "Scan failed"}, indent=2))
        else:
            for err in read_errors:
                print("ERROR: %s" % err, file=sys.stderr)
        return 2

    failed = result["errors"] > 0 or (args.strict and result["warnings"] > 0) or bool(read_errors)
    if args.json:
        report = {
            "ok": not failed,
            "root": result["root"],
            "project": result["project"],
            "findings": result["findings"],
            "readErrors": read_errors,
            "summary": {"errors": result["errors"], "warnings": result["warnings"]},
        }
        print(json.dumps(report, indent=2))
    else:
        for err in read_errors:
            print("ERROR: %s" % err, file=sys.stderr)
        for item in result["findings"]:
            print("%s:%s: %s [%s] %s" % (item["path"], item["line"], item["severity"].upper(), item["rule"], item["message"]))
        if not result["findings"] and not read_errors:
            print("PASS  secrets and lockfile  no findings")
        else:
            print("Result: %s" % ("FAIL" if failed else "PASS"))
            print("Findings: %d error(s), %d warning(s)" % (result["errors"], result["warnings"]))
    if read_errors:
        return 2
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
