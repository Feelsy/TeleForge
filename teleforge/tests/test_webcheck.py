"""Tests for tools/teleforge_webcheck.py. Run with: python3 -m unittest discover -s tests -p "test_*.py"."""

import contextlib
import importlib.util
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TOOL = ROOT / "tools" / "teleforge_webcheck.py"


def load_tool():
    spec = importlib.util.spec_from_file_location("teleforge_webcheck_under_test", TOOL)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def write_fixture(base: Path, broken: bool = False) -> Path:
    files = base / "files"
    files.mkdir(parents=True, exist_ok=True)
    (base / "server.js").write_text(
        'function handle(pathname) { if (pathname === "/api/known") { return true; } return false; }\n',
        encoding="utf-8",
    )
    (files / "hero.png").write_text("picture", encoding="utf-8")
    if not broken:
        (files / "index.html").write_text(
            """<!DOCTYPE html>
<html lang="en"><head>
<link rel="stylesheet" href="styles.css?v=1">
<script defer src="app.js?v=1"></script>
</head><body>
<a class="skip" href="#main">Skip</a>
<svg aria-hidden="true"><symbol id="i-check"></symbol></svg>
<main id="main">
  <svg><use href="#i-check"></use></svg>
  <label for="email">Email</label>
  <input id="email" name="email" type="email">
  <button type="button" aria-controls="panel">Open</button>
  <div id="panel" hidden></div>
  <a href="https://example.test" target="_blank" rel="noopener">Elsewhere</a>
</main>
</body></html>""",
            encoding="utf-8",
        )
        (files / "styles.css").write_text(
            ":root { --blue: #229ed9; }\nbody { color: var(--blue); }\n@keyframes fade { to { opacity: 1; } }\n",
            encoding="utf-8",
        )
        (files / "app.js").write_text(
            'const known = apiFetch("known");\n'
            'const panel = document.getElementById("panel");\n'
            'const link = `<a href="https://example.test" target="_blank" rel="noopener">x</a>`;\n'
            'const img = `<img src="${url}" alt="Photo" loading="lazy" decoding="async">`;\n',
            encoding="utf-8",
        )
        (files / "features.js").write_text('const main = document.getElementById("main");\n', encoding="utf-8")
        return base

    (files / "index.html").write_text(
        """<!DOCTYPE html>
<html lang="en"><head>
<link rel="stylesheet" href="styles.css">
<script defer src="app.js?v=1"></script>
<script defer src="missing.js?v=1"></script>
</head><body>
<svg aria-hidden="true"><symbol id="i-check"></symbol></svg>
<main id="main">
  <div id="dup"></div><div id="dup"></div>
  <button aria-controls="nope">Open</button>
  <label for="nope">Email</label>
  <input id="email" name="email" type="email">
  <a href="#nope">Broken anchor</a>
  <svg><use href="#i-missing"></use></svg>
  <img src="hero.png">
  <a href="https://example.test" target="_blank">Elsewhere</a>
</main>
</body></html>""",
        encoding="utf-8",
    )
    (files / "styles.css").write_text(
        ".x { color: var(--missing); }\n@keyframes fade { to { opacity: 1; } }\n@keyframes fade { to { opacity: 0; } }\n.y { color: red\n",
        encoding="utf-8",
    )
    (files / "app.js").write_text(
        'const ghost = document.getElementById("ghost");\n'
        'const broken = apiFetch("missing/route");\n'
        'const img = `<img src="${url}">`;\n'
        'const link = `<a href="https://example.test" target="_blank">x</a>`;\n',
        encoding="utf-8",
    )
    (files / "features.js").write_text("", encoding="utf-8")
    return base


class WebCheckTests(unittest.TestCase):
    def setUp(self):
        self.tool = load_tool()

    def test_repository_passes(self):
        result = self.tool.check_website(ROOT)
        self.assertTrue(result["ok"], "\n".join(result["errors"]))
        self.assertEqual(result["errors"], [])
        self.assertGreaterEqual(len(result["checks"]), 8)

    def test_clean_fixture_passes(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = write_fixture(Path(tmp))
            result = self.tool.check_website(root)
            self.assertTrue(result["ok"], "\n".join(result["errors"]))
            self.assertEqual(result["errors"], [])

    def test_broken_fixture_reports_problems(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = write_fixture(Path(tmp), broken=True)
            result = self.tool.check_website(root)
            self.assertFalse(result["ok"])
            failed = {check["name"] for check in result["checks"] if not check["ok"]}
            self.assertEqual(failed, {"html", "assets", "css", "js-ids", "api-routes", "images", "links"})
            text = "\n".join(result["errors"])
            expected = (
                'duplicate id "dup" is used 2 times',
                '<button> has no type attribute',
                'aria-controls="nope" names an id that does not exist',
                'label for="nope" names an id that does not exist',
                'link href="#nope" has no matching id',
                'SVG use href="#i-missing" has no matching symbol',
                "points to a missing file",
                'href="styles.css"> has no ?v= version',
                "CSS block(s) are not closed",
                "@keyframes fade is defined 2 times",
                "var(--missing) is not defined",
                'getElementById("ghost") names an id that does not exist',
                "calls /api/missing/route, but server.js has no matching route",
                "<img> has no alt attribute",
                '<img> with src needs loading="lazy", decoding="async"',
                'target="_blank" link needs rel="noopener"',
            )
            for snippet in expected:
                self.assertIn(snippet, text)

    def test_json_output_and_missing_folder(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = write_fixture(Path(tmp))
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                code = self.tool.main([str(root), "--json"])
            self.assertEqual(code, 0)
            report = json.loads(out.getvalue())
            self.assertTrue(report["ok"])
            self.assertEqual(report["errors"], [])
            self.assertIn("checks", report)

            err = io.StringIO()
            with contextlib.redirect_stderr(err):
                code = self.tool.main([str(Path(tmp) / "not-there")])
            self.assertEqual(code, 2)
            self.assertIn("Website folder not found", err.getvalue())

    def test_cli_text_output(self):
        process = __import__("subprocess").run(
            [sys.executable, str(TOOL)],
            cwd=str(ROOT.parent),
            capture_output=True,
            text=True,
            timeout=60,
        )
        self.assertEqual(process.returncode, 0, process.stdout + process.stderr)
        self.assertIn("PASS  html", process.stdout)
        self.assertIn("Result: 0 error(s)", process.stdout)


if __name__ == "__main__":
    unittest.main()
