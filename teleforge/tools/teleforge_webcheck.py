#!/usr/bin/env python3
"""TeleForge website checks: find broken links, IDs, assets, and API calls.

This tool uses the Python standard library only. It reads the TeleForge website
source (``files/`` and ``server.js``) and never changes any file.

Examples:
    python3 teleforge/tools/teleforge_webcheck.py
    python3 teleforge/tools/teleforge_webcheck.py --json

Checks:
    html        duplicate ids and attributes, button types, broken aria/label/
                anchor/SVG-symbol references
    assets      local files exist, CSS/JS links carry ?v=, version conflicts
    css         brace and comment balance, undefined custom properties, duplicate
                @keyframes names
    js-syntax   JavaScript syntax with Node.js (skipped with a warning if Node
                is not installed)
    js-ids      element ids used by app.js and features.js exist
    api-routes  frontend apiFetch/fetch paths match routes in server.js
    images      HTML/JS <img> tags have alt text; JS images with src load lazily
    links       target="_blank" links use rel="noopener" or "noreferrer"

Exit codes: 0 = no errors, 1 = errors found, 2 = source folder cannot be read.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
from collections import Counter
from html.parser import HTMLParser
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Sequence, Set, Tuple
from urllib.parse import unquote, urlsplit


class CheckError(Exception):
    """The website source cannot be read."""


def read_text(path: Path) -> str:
    try:
        return path.read_text(encoding="utf-8")
    except OSError as exc:
        raise CheckError(f"Cannot read {path}: {exc}") from exc


def line_number(text: str, position: int) -> int:
    return text.count("\n", 0, max(0, position)) + 1


class HtmlPage(HTMLParser):
    """Collect tags, ids, and duplicate attributes from one HTML page."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.ids: List[Tuple[str, int]] = []
        self.tags: List[Tuple[str, Dict[str, str], int]] = []
        self.duplicate_attrs: List[Tuple[str, str, int]] = []

    def handle_starttag(self, tag: str, attrs: List[Tuple[str, Optional[str]]]) -> None:
        line = self.getpos()[0]
        values: Dict[str, str] = {}
        seen: Set[str] = set()
        for name, value in attrs:
            if name in seen:
                self.duplicate_attrs.append((tag, name, line))
            seen.add(name)
            values[name] = value or ""
        if "id" in values:
            self.ids.append((values["id"], line))
        self.tags.append((tag, values, line))


def parse_page(path: Path) -> Tuple[HtmlPage, str]:
    text = read_text(path)
    parser = HtmlPage()
    try:
        parser.feed(text)
        parser.close()
    except Exception as exc:  # HTMLParser is strict about a few broken forms.
        raise CheckError(f"Cannot parse {path}: {exc}") from exc
    return parser, text


def local_script_srcs(pages: Iterable[Tuple[Path, HtmlPage]]) -> List[Path]:
    scripts: List[Path] = []
    for path, page in pages:
        for tag, attrs, _line in page.tags:
            if tag != "script" or not attrs.get("src"):
                continue
            parsed = urlsplit(attrs["src"])
            if parsed.scheme or parsed.netloc or not parsed.path or parsed.path.startswith("/"):
                continue
            target = (path.parent / unquote(parsed.path)).resolve()
            if target not in scripts:
                scripts.append(target)
    return scripts


def dynamic_ids(js_texts: Sequence[str], html_text: str) -> Set[str]:
    found: Set[str] = set()
    combined = "\n".join(js_texts) + "\n" + html_text
    patterns = (
        r"""\bid=["']([A-Za-z][\w:-]*)["']""",
        r"""\bid=\\?["']([A-Za-z][\w:-]*)\\?["']""",
        r"""setAttribute\(\s*["']id["']\s*,\s*["']([^"']+)["']""",
    )
    for pattern in patterns:
        found.update(re.findall(pattern, combined))
    return found


def check_html(
    pages: Sequence[Tuple[Path, HtmlPage]],
    js_texts: Sequence[str],
    root: Path,
) -> Dict[str, Any]:
    errors: List[str] = []
    dynamic = dynamic_ids(js_texts, "")
    index_ids: Set[str] = set()
    for path, page in pages:
        if path.name == "index.html":
            index_ids = {ident for ident, _line in page.ids}
    index_allowed = index_ids | dynamic
    page_ids = {path.resolve(): {ident for ident, _line in page.ids} for path, page in pages}
    rel = lambda p: p.relative_to(root).as_posix()

    for path, page in pages:
        name = rel(path)
        counts = Counter(ident for ident, _line in page.ids)
        for ident, count in sorted(counts.items()):
            if count > 1:
                line = next(line for value, line in page.ids if value == ident)
                errors.append(f"{name}:{line} duplicate id \"{ident}\" is used {count} times")
        for tag, attr, line in page.duplicate_attrs:
            errors.append(f"{name}:{line} <{tag}> has a duplicate \"{attr}\" attribute")

        allowed = index_allowed if path.name == "index.html" else page_ids[path.resolve()]
        for tag, attrs, line in page.tags:
            if tag == "button" and "type" not in attrs:
                errors.append(f"{name}:{line} <button> has no type attribute")
            for attr in ("aria-controls", "aria-labelledby", "aria-describedby", "aria-owns", "headers"):
                for token in attrs.get(attr, "").split():
                    if token not in allowed:
                        errors.append(f"{name}:{line} {attr}=\"{token}\" names an id that does not exist")
            if tag == "label" and attrs.get("for") and attrs["for"] not in allowed:
                errors.append(f"{name}:{line} label for=\"{attrs['for']}\" names an id that does not exist")
            if tag == "a":
                href = attrs.get("href", "")
                if href.startswith("#"):
                    fragment = href[1:]
                    if not fragment:
                        errors.append(f"{name}:{line} link href=\"#\" has no target")
                    elif fragment not in allowed:
                        errors.append(f"{name}:{line} link href=\"{href}\" has no matching id")
            if tag == "use":
                href = attrs.get("href", "") or attrs.get("xlink:href", "")
                if href.startswith("#"):
                    symbol = href[1:]
                    if symbol not in allowed:
                        errors.append(f"{name}:{line} SVG use href=\"{href}\" has no matching symbol")
            if attrs.get("list") and attrs["list"] not in allowed:
                errors.append(f"{name}:{line} list=\"{attrs['list']}\" names an id that does not exist")

    return {
        "name": "html",
        "ok": not errors,
        "summary": f"{len(pages)} page(s), {sum(len(page.ids) for _, page in pages)} id(s)",
        "errors": errors,
        "warnings": [],
    }


def check_assets(
    pages: Sequence[Tuple[Path, HtmlPage]],
    files_dir: Path,
    root: Path,
    js_texts: Sequence[str],
) -> Dict[str, Any]:
    errors: List[str] = []
    rel = lambda p: p.relative_to(root).as_posix()
    versions: Dict[str, Set[str]] = {}

    for path, page in pages:
        name = rel(path)
        for tag, attrs, line in page.tags:
            for attr in ("href", "src"):
                value = attrs.get(attr)
                if not value:
                    continue
                parsed = urlsplit(value)
                if parsed.scheme or parsed.netloc or not parsed.path:
                    continue
                if parsed.path.startswith("/"):
                    continue  # Server route or root-relative link, not a file in files/.
                target = (path.parent / unquote(parsed.path)).resolve()
                if not target.exists():
                    errors.append(f"{name}:{line} <{tag} {attr}=\"{value}\"> points to a missing file")
                    continue
                if parsed.path.endswith((".css", ".js")):
                    match = re.search(r"(?:^|&)v=(\d+)(?:&|$)", parsed.query)
                    if not parsed.query or "v=" not in parsed.query:
                        errors.append(f"{name}:{line} <{tag} {attr}=\"{value}\"> has no ?v= version")
                    elif not match:
                        errors.append(f"{name}:{line} <{tag} {attr}=\"{value}\"> has a non-numeric ?v= version")
                    else:
                        versions.setdefault(parsed.path, set()).add(match.group(1))

    for js_name, js_text in js_texts:
        for match in re.finditer(r"""["']([A-Za-z0-9_./-]+\.(?:js|css))\?v=(\d+)["']""", js_text):
            asset, version = match.group(1), match.group(2)
            target = (files_dir / asset).resolve()
            if not target.exists():
                errors.append(f"{js_name}: {asset}?v={version} points to a missing file")
            versions.setdefault(asset, set()).add(version)

    for asset, found in sorted(versions.items()):
        if len(found) > 1:
            errors.append(f"asset \"{asset}\" is referenced with conflicting versions: {', '.join(sorted(found))}")

    return {
        "name": "assets",
        "ok": not errors,
        "summary": "local files exist; CSS/JS links are versioned",
        "errors": errors,
        "warnings": [],
    }


def strip_css_comments_and_strings(css: str) -> str:
    """Replace comment and string bodies with spaces to inspect structure."""
    out: List[str] = []
    i = 0
    n = len(css)
    while i < n:
        ch = css[i]
        nxt = css[i + 1] if i + 1 < n else ""
        if ch == "/" and nxt == "*":
            end = css.find("*/", i + 2)
            if end == -1:
                out.append(css[i:])
                break
            out.append("".join("\n" if c == "\n" else " " for c in css[i:end + 2]))
            i = end + 2
            continue
        if ch in "\"'":
            quote = ch
            j = i + 1
            while j < n:
                if css[j] == "\\":
                    j += 2
                    continue
                if css[j] == quote:
                    j += 1
                    break
                j += 1
            out.append("".join("\n" if c == "\n" else " " for c in css[i:j]))
            i = j
            continue
        out.append(ch)
        i += 1
    return "".join(out)


def check_css(files_dir: Path, root: Path, js_texts: Sequence[str], pages: Sequence[Tuple[Path, HtmlPage]]) -> Dict[str, Any]:
    errors: List[str] = []
    rel = lambda p: p.relative_to(root).as_posix()
    css_files = sorted(files_dir.glob("*.css"))
    if not css_files:
        return {"name": "css", "ok": False, "summary": "no CSS files", "errors": ["No .css files in files/."], "warnings": []}

    warnings: List[str] = []
    defined: Set[str] = set()
    uses: List[Tuple[str, int, str, bool]] = []
    keyframes: List[Tuple[str, str, int]] = []
    rule_blocks = 0

    for path in css_files:
        name = rel(path)
        text = read_text(path)
        clean = strip_css_comments_and_strings(text)
        # Locate comments that are never closed.
        comment_open = text.rfind("/*")
        comment_close = text.rfind("*/")
        if comment_open != -1 and comment_open > comment_close:
            errors.append(f"{name}:{line_number(text, comment_open)} CSS comment is not closed")

        depth = 0
        for index, ch in enumerate(clean):
            if ch == "{":
                depth += 1
                rule_blocks += 1
            elif ch == "}":
                depth -= 1
                if depth < 0:
                    errors.append(f"{name}:{line_number(text, index)} extra closing brace \"}}\"")
                    depth = 0
        if depth != 0:
            errors.append(f"{name}:{depth} CSS block(s) are not closed at the end of the file")

        for match in re.finditer(r"(?<![\w-])(--[A-Za-z_][\w-]*)\s*:", clean):
            defined.add(match.group(1))
        for match in re.finditer(r"var\(\s*(--[A-Za-z_][\w-]*)\s*(,)?", clean):
            uses.append((name, line_number(text, match.start()), match.group(1), bool(match.group(2))))
        for match in re.finditer(r"@keyframes\s+([\w-]+)", clean):
            keyframes.append((match.group(1), name, line_number(text, match.start())))

    keyframe_lines: Dict[str, List[Tuple[str, int]]] = {}
    for keyframe, name, line in keyframes:
        keyframe_lines.setdefault(keyframe, []).append((name, line))
    for keyframe, places in sorted(keyframe_lines.items()):
        if len(places) > 1:
            where = ", ".join(f"{name}:{line}" for name, line in places)
            errors.append(f"@keyframes {keyframe} is defined {len(places)} times ({where})")

    js_set: Set[str] = set()
    for js_name, js_text in js_texts:
        js_set.update(re.findall(r"""setProperty\(\s*["'](--[A-Za-z_][\w-]*)["']""", js_text))
    inline_set: Set[str] = set()
    for _path, page in pages:
        for _tag, attrs, _line in page.tags:
            style = attrs.get("style", "")
            if "--" in style:
                inline_set.update(re.findall(r"(--[A-Za-z_][\w-]*)\s*:", style))

    for name, line, prop, has_fallback in uses:
        if prop in defined or prop in js_set or prop in inline_set:
            continue
        if has_fallback:
            warnings.append(f"{name}:{line} var({prop}) has no definition in CSS or script (fallback is used)")
        else:
            errors.append(f"{name}:{line} var({prop}) is not defined in CSS or script")

    return {
        "name": "css",
        "ok": not errors,
        "summary": f"{len(css_files)} file(s), {rule_blocks} block(s), {len(uses)} var() use(s)",
        "errors": errors,
        "warnings": warnings,
    }


def check_js_syntax(
    js_files: Sequence[Path],
    node_bin: Optional[str],
    root: Path,
) -> Dict[str, Any]:
    errors: List[str] = []
    warnings: List[str] = []
    rel = lambda p: p.relative_to(root).as_posix()
    node = node_bin or os.environ.get("NODE") or "node"
    if shutil.which(node) is None:
        return {
            "name": "js-syntax",
            "ok": True,
            "summary": f"{len(js_files)} file(s); Node.js not found",
            "errors": [],
            "warnings": [f"Node.js (\"{node}\") was not found, so JavaScript syntax was not checked."],
        }
    for path in js_files:
        if not path.exists():
            errors.append(f"{rel(path)} does not exist")
            continue
        try:
            result = subprocess.run(
                [node, "--check", str(path)],
                capture_output=True,
                text=True,
                timeout=30,
            )
        except (OSError, subprocess.TimeoutExpired) as exc:
            errors.append(f"{rel(path)} could not be checked: {exc}")
            continue
        if result.returncode != 0:
            detail = (result.stderr or result.stdout or "syntax error").strip().splitlines()
            message = detail[-1] if detail else "syntax error"
            errors.append(f"{rel(path)} has a JavaScript syntax error: {message[:240]}")
    return {
        "name": "js-syntax",
        "ok": not errors,
        "summary": f"{len(js_files)} file(s) checked with Node.js",
        "errors": errors,
        "warnings": warnings,
    }


def extract_js_selector_ids(js_text: str) -> List[Tuple[int, str, str]]:
    """Return (line, id, source snippet) for literal #id selectors in a script."""
    found: List[Tuple[int, str, str]] = []
    patterns = (
        r"""\$\$?\(\s*(["\'])(#[^"\']*)\1\s*\)""",
        r"""querySelector(?:All)?\(\s*(["\'])(#[^"\']*)\1""",
        r"""closest\(\s*(["\'])(#[^"\']*)\1""",
        r"""getElementById\(\s*(["\'])([A-Za-z][\w-]*)\1""",
    )
    for pattern in patterns:
        for match in re.finditer(pattern, js_text):
            quote, value = match.group(1), match.group(2)
            if pattern.startswith("getElementById"):
                ident = value
                snippet = f"getElementById(\"{ident}\")"
            else:
                if not value.startswith("#") or value.startswith("#$"):
                    continue
                id_match = re.match(r"#([A-Za-z][\w-]*)", value)
                if not id_match:
                    continue
                ident = id_match.group(1)
                snippet = f"\"{value}\""
            found.append((line_number(js_text, match.start()), ident, snippet))
    return found


def check_js_ids(js_texts: Sequence[Tuple[str, str]], allowed_ids: Set[str]) -> Dict[str, Any]:
    errors: List[str] = []
    count = 0
    for name, text in js_texts:
        for line, ident, snippet in extract_js_selector_ids(text):
            count += 1
            if ident not in allowed_ids:
                errors.append(f"{name}:{line} {snippet} names an id that does not exist")
    return {
        "name": "js-ids",
        "ok": not errors,
        "summary": f"{count} literal id selector(s) checked",
        "errors": errors,
        "warnings": [],
    }


def read_js_string(text: str, start: int) -> Tuple[Optional[str], int]:
    if start >= len(text) or text[start] not in "\"'`":
        return None, start
    quote = text[start]
    i = start + 1
    out: List[str] = []
    while i < len(text):
        ch = text[i]
        if ch == "\\":
            if i + 1 < len(text):
                out.append(text[i:i + 2])
                i += 2
                continue
            break
        if ch == quote:
            return "".join(out), i + 1
        if quote == "`" and ch == "$" and i + 1 < len(text) and text[i + 1] == "{":
            depth = 1
            j = i + 2
            while j < len(text) and depth:
                if text[j] == "{":
                    depth += 1
                elif text[j] == "}":
                    depth -= 1
                j += 1
            out.append(text[i:j])
            i = j
            continue
        if quote != "`" and ch == "\n":
            return None, start
        out.append(ch)
        i += 1
    return None, start


def normalize_frontend_path(value: str) -> Optional[str]:
    value = value.strip()
    if not value:
        return None
    if value.startswith("api/"):
        value = "/" + value
    elif not value.startswith("/api/"):
        value = "/api/" + value.lstrip("/")

    def replace_expression(match: "re.Match[str]") -> str:
        expression = match.group(1)
        # Expressions that only add a query string (for example ?refresh=1)
        # are optional; all other expressions stand for one path segment.
        return "" if "?" in expression else ":x"

    value = re.sub(r"\$\{([^{}]*)\}", replace_expression, value)
    value = value.split("?", 1)[0].split("#", 1)[0]
    value = re.sub(r"/+", "/", value).rstrip("/")
    return value if value.startswith("/api") else None


def extract_frontend_paths(js_texts: Sequence[Tuple[str, str]]) -> List[Tuple[str, int, str]]:
    found: List[Tuple[str, int, str]] = []
    for name, text in js_texts:
        for match in re.finditer(r"\b(apiFetch|fetch)\s*\(\s*", text):
            value, end = read_js_string(text, match.end())
            if value is None:
                continue
            path = normalize_frontend_path(value)
            if not path:
                continue
            found.append((name, line_number(text, match.start()), path))
    return found


def normalize_server_regex(raw: str) -> Optional[str]:
    path = raw.replace("\\/", "/")
    previous = None
    while previous != path:
        previous = path
        path = re.sub(r"\((?:\\.|[^()])*\)", ":x", path)
    path = re.sub(r"\[(?:\\.|[^\]])*\][+*?]?", ":x", path)
    path = path.replace("\\.", ".").replace("\\-", "-").replace("\\_", "_")
    path = path.strip("^$")
    path = re.sub(r"/+", "/", path)
    if not path.startswith("/"):
        path = "/" + path
    path = path.rstrip("/") or "/"
    if not path.startswith("/api"):
        return None
    if "(" in path or "[" in path or "\\" in path:
        return None
    return path


def extract_server_routes(server_text: str) -> Tuple[Set[str], Set[str], List[str]]:
    exact: Set[str] = set()
    prefixes: Set[str] = set()
    skipped: List[str] = []
    for match in re.finditer(r"""pathname\s*===\s*(["'])(/api/[^"']*)\1""", server_text):
        route = match.group(2).split("?", 1)[0].rstrip("/") or "/"
        if "\\" not in route:
            exact.add(re.sub(r"/+", "/", route))
    for line in server_text.splitlines():
        match = re.search(r"""pathname\.match\(\s*/\^(.*?)\$?\s*/\s*[a-z]*\s*\)""", line)
        if match:
            normalized = normalize_server_regex(match.group(1))
            if normalized:
                exact.add(normalized)
            else:
                skipped.append(line.strip())
        match = re.search(r"""pathname\.startsWith\(\s*(["'])(/api/[^"']*)\1\s*\)""", line)
        if match:
            route = match.group(2).split("?", 1)[0].rstrip("/")
            if route:
                prefixes.add(route + "/")
    return exact, prefixes, skipped


def check_api_routes(js_texts: Sequence[Tuple[str, str]], server_text: str) -> Dict[str, Any]:
    errors: List[str] = []
    exact, prefixes, skipped = extract_server_routes(server_text)
    calls = extract_frontend_paths(js_texts)
    for name, line, path in calls:
        if path in exact or any(path.startswith(prefix) or path == prefix.rstrip("/") for prefix in prefixes):
            continue
        errors.append(f"{name}:{line} calls {path}, but server.js has no matching route")
    warnings = []
    if skipped:
        warnings.append(f"{len(skipped)} server route pattern(s) could not be read and were skipped")
    return {
        "name": "api-routes",
        "ok": not errors,
        "summary": f"{len(calls)} frontend call(s) checked against {len(exact)} route(s)",
        "errors": errors,
        "warnings": warnings,
    }


def check_images(
    pages: Sequence[Tuple[Path, HtmlPage]],
    js_texts: Sequence[Tuple[str, str]],
    root: Path,
) -> Dict[str, Any]:
    errors: List[str] = []
    rel = lambda p: p.relative_to(root).as_posix()
    count = 0

    for path, _page in pages:
        text = read_text(path)
        for match in re.finditer(r"<img\b[^>]*>", text, re.S):
            count += 1
            tag = match.group(0)
            line = line_number(text, match.start())
            if not re.search(r"\balt\s*=", tag):
                errors.append(f"{rel(path)}:{line} <img> has no alt attribute")

    for name, text in js_texts:
        for match in re.finditer(r"<img\b[^>]*>", text, re.S):
            count += 1
            tag = match.group(0)
            line = line_number(text, match.start())
            if not re.search(r"\balt\s*=", tag):
                errors.append(f"{name}:{line} <img> template has no alt attribute")
            if re.search(r"\bsrc\s*=", tag):
                missing = []
                if not re.search(r"""\bloading\s*=\s*["']lazy["']""", tag):
                    missing.append('loading="lazy"')
                if not re.search(r"""\bdecoding\s*=\s*["']async["']""", tag):
                    missing.append('decoding="async"')
                if missing:
                    errors.append(f"{name}:{line} <img> with src needs {', '.join(missing)}")

    return {
        "name": "images",
        "ok": not errors,
        "summary": f"{count} image tag(s) checked",
        "errors": errors,
        "warnings": [],
    }


def check_links(
    pages: Sequence[Tuple[Path, HtmlPage]],
    js_texts: Sequence[Tuple[str, str]],
    root: Path,
) -> Dict[str, Any]:
    errors: List[str] = []
    rel = lambda p: p.relative_to(root).as_posix()
    count = 0
    pattern = re.compile(r"""<a\b[^>]*\btarget\s*=\s*["']_blank["'][^>]*>""", re.I | re.S)

    for path, _page in pages:
        text = read_text(path)
        for match in pattern.finditer(text):
            count += 1
            tag = match.group(0)
            if not re.search(r"""\brel\s*=\s*["'][^"']*(?:noopener|noreferrer)""", tag, re.I):
                errors.append(f"{rel(path)}:{line_number(text, match.start())} target=\"_blank\" link needs rel=\"noopener\"")

    for name, text in js_texts:
        for match in pattern.finditer(text):
            count += 1
            tag = match.group(0)
            if not re.search(r"""\brel\s*=\s*["'][^"']*(?:noopener|noreferrer)""", tag, re.I):
                errors.append(f"{name}:{line_number(text, match.start())} target=\"_blank\" link needs rel=\"noopener\"")

    return {
        "name": "links",
        "ok": not errors,
        "summary": f"{count} new-tab link(s) checked",
        "errors": errors,
        "warnings": [],
    }


def collect_js_files(files_dir: Path, pages: Sequence[Tuple[Path, HtmlPage]], js_texts: Sequence[Tuple[str, str]]) -> List[Path]:
    files: List[Path] = []
    for path in local_script_srcs(pages):
        if path.exists() and path not in files:
            files.append(path)
    for _name, text in js_texts:
        for match in re.finditer(r"""["']([A-Za-z0-9_./-]+\.js)\?v=\d+["']""", text):
            target = (files_dir / match.group(1)).resolve()
            if target.exists() and target not in files:
                files.append(target)
    return files


def check_website(root: Path, node_bin: Optional[str] = None) -> Dict[str, Any]:
    root = root.resolve()
    files_dir = root / "files"
    server_path = root / "server.js"
    if not files_dir.is_dir():
        raise CheckError(f"Website folder not found: {files_dir}")
    if not (files_dir / "index.html").is_file():
        raise CheckError(f"Home page not found: {files_dir / 'index.html'}")
    if not server_path.is_file():
        raise CheckError(f"Server file not found: {server_path}")

    html_paths = sorted(files_dir.glob("*.html"))
    pages: List[Tuple[Path, HtmlPage]] = []
    page_text: Dict[Path, str] = {}
    for path in html_paths:
        page, text = parse_page(path)
        pages.append((path, page))
        page_text[path] = text

    js_files = [files_dir / "app.js", files_dir / "features.js"]
    js_texts: List[Tuple[str, str]] = []
    rel = lambda p: p.relative_to(root).as_posix()
    for path in js_files:
        if path.exists():
            js_texts.append((rel(path), read_text(path)))

    all_js_text = "\n".join(text for _name, text in js_texts)
    allowed_ids = {ident for _path, page in pages for ident, _line in page.ids}
    allowed_ids |= dynamic_ids([all_js_text], "\n".join(page_text.values()))

    checks: List[Dict[str, Any]] = []
    checks.append(check_html(pages, [text for _name, text in js_texts], root))
    checks.append(check_assets(pages, files_dir, root, js_texts))
    checks.append(check_css(files_dir, root, js_texts, pages))
    js_files = collect_js_files(files_dir, pages, js_texts)
    if server_path.resolve() not in js_files:
        js_files.append(server_path.resolve())
    checks.append(check_js_syntax(js_files, node_bin, root))
    checks.append(check_js_ids(js_texts, allowed_ids))
    checks.append(check_api_routes(js_texts, read_text(server_path)))
    checks.append(check_images(pages, js_texts, root))
    checks.append(check_links(pages, js_texts, root))

    errors = [f"{check['name']}: {error}" for check in checks for error in check["errors"]]
    warnings = [f"{check['name']}: {warning}" for check in checks for warning in check["warnings"]]
    return {
        "ok": not errors,
        "root": str(root),
        "checks": checks,
        "errors": errors,
        "warnings": warnings,
    }


def print_report(result: Dict[str, Any]) -> None:
    print(f"TeleForge website check: {result['root']}")
    for check in result["checks"]:
        status = "PASS" if check["ok"] else "FAIL"
        print(f"{status}  {check['name']:<11} {check['summary']}")
        for error in check["errors"]:
            print(f"      - {error}")
        for warning in check["warnings"]:
            print(f"      warning: {warning}")
    print(f"Result: {len(result['errors'])} error(s), {len(result['warnings'])} warning(s)")


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="teleforge_webcheck.py",
        description="Check TeleForge website links, ids, assets, CSS, JavaScript, and API routes (stdlib only).",
    )
    parser.add_argument(
        "root",
        nargs="?",
        default=str(Path(__file__).resolve().parent.parent),
        help="TeleForge folder that holds server.js and files/ (default: this tool's parent folder).",
    )
    parser.add_argument("--json", action="store_true", help="Print the report as JSON.")
    parser.add_argument("--node", default=None, help="Node.js program for the syntax check (default: NODE or node).")
    return parser


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        result = check_website(Path(args.root), node_bin=args.node)
    except CheckError as exc:
        if getattr(args, "json", False):
            print(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False))
        else:
            print(f"Error: {exc}", file=sys.stderr)
        return 2
    if args.json:
        print(json.dumps(result, indent=2, ensure_ascii=False))
    else:
        print_report(result)
    return 0 if result["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
