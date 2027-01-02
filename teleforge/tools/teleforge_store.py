#!/usr/bin/env python3
"""TeleForge store utilities: audit, compare, export, and test backups.

This tool uses the Python standard library only. It reads a store backup in one
of three forms: the .tar archive from the admin panel, a .json database backup,
or an unpacked data directory (with db.json and a media/ folder).

Examples:
    python3 tools/teleforge_store.py audit /path/to/teleforge-backup.tar
    python3 tools/teleforge_store.py diff old-backup.tar new-backup.tar
    python3 tools/teleforge_store.py export data/db.json --format csv --out listings.csv
    python3 tools/teleforge_store.py redact backup.tar --out safe-backup.tar
    python3 tools/teleforge_store.py check /path/to/backups --max-age-hours 24
    python3 tools/teleforge_store.py check-links /path/to/backups
"""

from __future__ import annotations

import argparse
import concurrent.futures
import copy
import csv
import hashlib
import http.client
import io
import ipaddress
import json
import math
import os
import re
import secrets
import shutil
import socket
import ssl
import subprocess
import sys
import tarfile
import tempfile
import time
from urllib.parse import parse_qs, urljoin, urlsplit
from collections import Counter
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Sequence, Set, Tuple

ARRAY_KEYS: Tuple[Tuple[str, str], ...] = (
    ("submissions", "submissions"),
    ("published", "live listings"),
    ("saved", "saved lists"),
    ("media", "uploaded media"),
    ("sessions", "signed-in sessions"),
    ("issueReports", "bug reports"),
    ("notifications", "notices"),
    ("takenDown", "taken-down listings"),
    ("showcaseRequests", "showcase updates"),
    ("reviewerNotices", "reviewer notices"),
    ("reviewerInvites", "reviewer invites"),
    ("sync", "settings backups"),
    ("activity", "activity"),
    ("telegramLinks", "Telegram links"),
    ("telegramConnected", "Telegram connections"),
    ("telegramTickets", "telegram tickets"),
    ("telegramUpdates", "Telegram updates"),
    ("passwordResets", "password resets"),
    ("emailVerifications", "email verifications"),
    ("adminLog", "action log"),
)
OBJECT_KEYS: Tuple[Tuple[str, str], ...] = (
    ("stats", "stats"),
    ("compat", "compatibility checks"),
    ("statusHistory", "status history"),
    ("engine", "review engine settings"),
)
SUBMISSION_STATUSES = {"pending", "approved", "changes_requested", "rejected"}
USER_ROLES = {"user", "admin"}
MAX_DB_BYTES = 12 * 1024 * 1024
MAX_MEDIA_BYTES = 500 * 1024 * 1024
SAFE_MEDIA_FILE_RE = re.compile(
    r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"
    r"\.(png|jpg|webp|gif|mp4|webm)$"
)
HEX_RE = re.compile(r"^[0-9a-f]+$")
EMAIL_RE = re.compile(
    r"[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@"
    r"[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?"
    r"(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+"
)
REDACTED_PASSWORD = "[redacted password hash]"
REDACTED_SESSION = "[redacted session hash]"
REDACTED_CODE = "[redacted code]"
REDACTED_TELEGRAM = "[redacted telegram]"
REDACTED_EMAIL = "[redacted email]"
REDACTED_SIGNING_KEY = "[redacted signing key]"
EXPORT_COLUMNS = [
    "id",
    "ref",
    "name",
    "category",
    "pitch",
    "link",
    "publishedAt",
    "owner",
    "views",
    "adds",
    "connects",
    "saved",
    "connected",
    "media",
    "scanStatus",
    "scanRisk",
]


class StoreError(Exception):
    """The source cannot be read as a TeleForge store backup."""


@dataclass
class StoreData:
    db: Dict[str, Any]
    source_type: str
    source: str
    media_files: Optional[Dict[str, int]] = None
    load_issues: List[Dict[str, str]] = field(default_factory=list)
    created_at: Optional[float] = None


def is_object(value: Any) -> bool:
    return isinstance(value, dict)


def as_list(db: Dict[str, Any], key: str) -> List[Any]:
    value = db.get(key)
    return value if isinstance(value, list) else []


def as_dict(db: Dict[str, Any], key: str) -> Dict[str, Any]:
    value = db.get(key)
    return value if isinstance(value, dict) else {}


def text(value: Any) -> str:
    return value if isinstance(value, str) else ""


def media_name_from_url(url: Any) -> Optional[str]:
    if not isinstance(url, str):
        return None
    match = re.search(r"/api/media/([^/?#]+)$", url.strip())
    if match:
        return match.group(1)
    return None


def media_magic_ok(filename: str, head: bytes) -> bool:
    ext = filename.rsplit(".", 1)[-1].lower()
    if ext == "png":
        return head.startswith(b"\x89PNG\r\n\x1a\n")
    if ext == "jpg":
        return head.startswith(b"\xff\xd8\xff")
    if ext == "webp":
        return len(head) >= 12 and head[:4] == b"RIFF" and head[8:12] == b"WEBP"
    if ext == "gif":
        return head.startswith((b"GIF87a", b"GIF89a"))
    if ext == "mp4":
        return len(head) >= 8 and head[4:8] == b"ftyp"
    if ext == "webm":
        return head.startswith(b"\x1a\x45\xdf\xa3")
    return False


def file_mtime(path: Path) -> Optional[float]:
    try:
        return path.stat().st_mtime
    except OSError:
        return None


def load_json_db(path: Path) -> Tuple[Dict[str, Any], List[Dict[str, str]]]:
    try:
        raw = path.read_bytes()
    except OSError as exc:
        raise StoreError(f"Could not read {path}: {exc.strerror or exc}") from exc
    if len(raw) > MAX_DB_BYTES:
        raise StoreError(
            f"{path} is larger than the {MAX_DB_BYTES // (1024 * 1024)} MB database limit."
        )
    try:
        parsed = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise StoreError(f"{path} is not valid JSON: {exc}") from exc
    if not is_object(parsed):
        raise StoreError(f"{path} does not hold a JSON object.")
    if parsed.get("format") == "telestore-backup":
        raise StoreError(
            f"{path} is a Backup & sync settings file, not a store database."
        )
    return parsed, []


def load_tar_source(path: Path) -> StoreData:
    issues: List[Dict[str, str]] = []
    db: Optional[Dict[str, Any]] = None
    db_mtime: Optional[float] = None
    media_files: Dict[str, int] = {}
    media_bytes = 0
    try:
        with tarfile.open(path, "r:*") as archive:
            for member in archive.getmembers():
                name = member.name
                if member.isdir() and name in (".", "./", "media", "media/"):
                    continue
                if not member.isfile():
                    issues.append(
                        {
                            "code": "archive.entry_type",
                            "severity": "error",
                            "message": f"Archive entry {name!r} is not a regular file. The server will reject this archive.",
                        }
                    )
                    continue
                if name in ("db.json", "./db.json"):
                    if db is not None:
                        issues.append(
                            {
                                "code": "archive.duplicate_db",
                                "severity": "error",
                                "message": "The archive holds more than one database file. The server will reject it.",
                            }
                        )
                        continue
                    if member.size > MAX_DB_BYTES:
                        issues.append(
                            {
                                "code": "archive.db_size",
                                "severity": "error",
                                "message": f"db.json is larger than the {MAX_DB_BYTES // (1024 * 1024)} MB limit. The server will reject it.",
                            }
                        )
                        continue
                    handle = archive.extractfile(member)
                    raw = handle.read(MAX_DB_BYTES + 1) if handle else b""
                    try:
                        parsed = json.loads(raw.decode("utf-8"))
                    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
                        issues.append(
                            {
                                "code": "archive.db_json",
                                "severity": "error",
                                "message": f"db.json inside the archive is not valid JSON: {exc}",
                            }
                        )
                        continue
                    if not is_object(parsed):
                        issues.append(
                            {
                                "code": "archive.db_object",
                                "severity": "error",
                                "message": "db.json inside the archive is not a JSON object.",
                            }
                        )
                        continue
                    db = parsed
                    db_mtime = float(member.mtime) if member.mtime > 0 else None
                    continue
                normalized = name[2:] if name.startswith("./") else name
                if normalized.startswith("media/"):
                    filename = normalized[len("media/") :]
                    if not SAFE_MEDIA_FILE_RE.match(filename) or "/" in filename:
                        issues.append(
                            {
                                "code": "archive.media_name",
                                "severity": "error",
                                "message": f"Archive entry {name!r} has an invalid media file name. The server will reject it.",
                            }
                        )
                        continue
                    if filename in media_files:
                        issues.append(
                            {
                                "code": "archive.media_duplicate",
                                "severity": "error",
                                "message": f"Archive entry media/{filename} appears more than once.",
                            }
                        )
                        continue
                    if member.size <= 0:
                        issues.append(
                            {
                                "code": "archive.media_empty",
                                "severity": "error",
                                "message": f"Archive media file {filename} is empty.",
                            }
                        )
                        continue
                    handle = archive.extractfile(member)
                    head = handle.read(16) if handle else b""
                    if not media_magic_ok(filename, head):
                        issues.append(
                            {
                                "code": "archive.media_magic",
                                "severity": "error",
                                "message": f"Archive media file {filename} does not match its file type.",
                            }
                        )
                        continue
                    media_bytes += member.size
                    if media_bytes > MAX_MEDIA_BYTES:
                        issues.append(
                            {
                                "code": "archive.media_limit",
                                "severity": "error",
                                "message": f"The media files pass the {MAX_MEDIA_BYTES // (1024 * 1024)} MB archive limit.",
                            }
                        )
                        continue
                    media_files[filename] = member.size
                    continue
                issues.append(
                    {
                        "code": "archive.unexpected_entry",
                        "severity": "error",
                        "message": f"Archive entry {name!r} is not allowed in a TeleForge backup. The server will reject it.",
                    }
                )
    except (OSError, tarfile.TarError, EOFError) as exc:
        raise StoreError(f"Could not read backup archive {path}: {exc}") from exc
    if db is None:
        if issues:
            # Still return a report that shows the archive problems.
            db = {}
        else:
            raise StoreError(
                f"{path} is not a TeleForge backup archive: it has no db.json file."
            )
    if db_mtime is None:
        try:
            db_mtime = path.stat().st_mtime
        except OSError:
            db_mtime = None
    return StoreData(
        db=db,
        source_type="tar",
        source=str(path),
        media_files=media_files,
        load_issues=issues,
        created_at=db_mtime,
    )


def load_dir_source(path: Path) -> StoreData:
    db_path = path / "db.json"
    if not db_path.is_file():
        raise StoreError(f"{path} does not hold a db.json file.")
    db, issues = load_json_db(db_path)
    media_dir = path / "media"
    media_files: Dict[str, int] = {}
    if media_dir.is_dir():
        try:
            for child in sorted(media_dir.iterdir()):
                if not child.is_file():
                    continue
                if not SAFE_MEDIA_FILE_RE.match(child.name):
                    issues.append(
                        {
                            "code": "archive.media_name",
                            "severity": "warning",
                            "message": f"Media folder file {child.name!r} is not a valid TeleForge media name and will be ignored.",
                        }
                    )
                    continue
                try:
                    size = child.stat().st_size
                    with child.open("rb") as handle:
                        head = handle.read(16)
                except OSError as exc:
                    issues.append(
                        {
                            "code": "archive.media_unreadable",
                            "severity": "error",
                            "message": f"Could not read media file {child.name}: {exc.strerror or exc}",
                        }
                    )
                    continue
                if size <= 0 or not media_magic_ok(child.name, head):
                    issues.append(
                        {
                            "code": "archive.media_magic",
                            "severity": "error",
                            "message": f"Media file {child.name} is empty or does not match its file type.",
                        }
                    )
                    continue
                media_files[child.name] = size
        except OSError as exc:
            issues.append(
                {
                    "code": "archive.media_folder",
                    "severity": "warning",
                    "message": f"Could not list the media folder: {exc.strerror or exc}",
                }
            )
        return StoreData(db=db, source_type="directory", source=str(path), media_files=media_files, load_issues=issues, created_at=file_mtime(db_path))
    return StoreData(db=db, source_type="directory", source=str(path), media_files=None, load_issues=issues, created_at=file_mtime(db_path))


def load_source(value: str) -> StoreData:
    path = Path(value)
    if not path.exists():
        raise StoreError(f"Source not found: {path}")
    if path.is_dir():
        return load_dir_source(path)
    if not path.is_file():
        raise StoreError(f"Source is not a file or directory: {path}")
    if path.suffix.lower() in (".tar",) or tarfile.is_tarfile(path):
        try:
            return load_tar_source(path)
        except StoreError:
            raise
    db, issues = load_json_db(path)
    return StoreData(db=db, source_type="json", source=str(path), media_files=None, load_issues=issues, created_at=file_mtime(path))


class Auditor:
    def __init__(self) -> None:
        self.issues: List[Dict[str, Any]] = []
        self._seen: Dict[str, Dict[str, Any]] = {}

    def add(self, code: str, severity: str, message: str, sample: str = "") -> None:
        """Add an aggregated issue. Repeated calls with the same code add to the count."""
        existing = self._seen.get(code)
        if existing is None:
            entry: Dict[str, Any] = {
                "code": code,
                "severity": severity,
                "message": message,
                "count": 1,
            }
            if sample:
                entry["samples"] = [sample]
            self._seen[code] = entry
            self.issues.append(entry)
            return
        existing["count"] += 1
        if severity == "error":
            existing["severity"] = "error"
        if sample:
            samples = existing.setdefault("samples", [])
            if len(samples) < 5 and sample not in samples:
                samples.append(sample)

    def extend(self, entries: Iterable[Dict[str, str]]) -> None:
        for item in entries:
            self.add(
                item.get("code", "archive.unknown"),
                item.get("severity", "error"),
                item.get("message", "Unknown archive problem."),
            )

    @property
    def error_count(self) -> int:
        return sum(item["count"] for item in self.issues if item["severity"] == "error")

    @property
    def warning_count(self) -> int:
        return sum(item["count"] for item in self.issues if item["severity"] == "warning")


def collect_references(
    auditor: Auditor,
    rows: List[Any],
    users: Dict[str, Dict[str, Any]],
    code: str,
    label: str,
) -> int:
    orphans = 0
    for row in rows:
        if not is_object(row):
            auditor.add(f"{code}.record", "error", f"A {label} record is not an object.", repr(row)[:80])
            continue
        user_id = row.get("userId")
        if isinstance(user_id, str) and user_id and user_id not in users:
            orphans += 1
            auditor.add(f"{code}.user", "error", f"{label} rows point to an account that is not in the backup.", f"userId={user_id}")
    return orphans


def audit_store(store: StoreData) -> Dict[str, Any]:
    auditor = Auditor()
    auditor.extend(store.load_issues)
    db = store.db
    users_list = db.get("users")
    if not isinstance(users_list, list):
        auditor.add("schema.users", "error", "The database has no users list. The server will reject this file as a store backup.")
        return finish_audit(store, auditor, {})
    if not users_list:
        auditor.add("schema.users_empty", "error", "The database has no accounts. The server will reject this file as a store backup.")

    for key, label in ARRAY_KEYS:
        if key not in db:
            auditor.add("schema.missing_list", "warning", f"The database has no {label} list. The server uses an empty list for it.", key)
        elif not isinstance(db[key], list):
            auditor.add(f"schema.{key}", "error", f"The {label} list is not an array. The server will reject this database.")
    for key, label in OBJECT_KEYS:
        if key in db and not is_object(db[key]):
            auditor.add(f"schema.{key}", "error", f"The {label} settings are not an object. The server will reject this database.")

    users: Dict[str, Dict[str, Any]] = {}
    emails: Dict[str, str] = {}
    active_admins = 0
    for index, user in enumerate(users_list):
        if not is_object(user):
            auditor.add("users.record", "error", "An account record is not an object.", f"index={index}")
            continue
        user_id = user.get("id")
        email = user.get("email")
        if not isinstance(user_id, str) or not user_id:
            auditor.add("users.id", "error", "An account has no id.", f"index={index}")
            continue
        if user_id in users:
            auditor.add("users.duplicate_id", "error", "Two accounts have the same id.", user_id)
            continue
        users[user_id] = user
        if not isinstance(email, str) or not email:
            auditor.add("users.email", "error", "An account has no email address.", user_id)
        else:
            lowered = email.strip().lower()
            if lowered in emails:
                auditor.add("users.duplicate_email", "error", "Two accounts have the same email address.", email)
            emails[lowered] = user_id
        role = user.get("role")
        if role not in USER_ROLES:
            auditor.add("users.role", "warning", "An account has an unknown role.", f"{user_id}: {role!r}")
        if role == "admin" and not user.get("suspended"):
            active_admins += 1
        for secret_field in ("password", "passwordHash", "plainPassword"):
            if secret_field in user:
                auditor.add("users.plaintext", "error", "An account holds a plaintext or unsupported password field.", f"{user_id}: {secret_field}")
        salt = user.get("salt")
        password_hash = user.get("hash")
        salt_ok = isinstance(salt, str) and len(salt) == 32 and bool(HEX_RE.match(salt))
        hash_ok = isinstance(password_hash, str) and len(password_hash) == 128 and bool(HEX_RE.match(password_hash))
        if not salt_ok or not hash_ok:
            auditor.add("users.password_hash", "error", "An account has a damaged password hash. The account cannot sign in.", user_id)
    if users and active_admins == 0:
        auditor.add("users.no_admin", "warning", "The backup has no active reviewer account. Nobody can open the admin panel after a restore.")

    sessions = as_list(db, "sessions")
    saved = as_list(db, "saved")
    sync = as_list(db, "sync")
    notifications = as_list(db, "notifications")
    submissions = as_list(db, "submissions")
    published = as_list(db, "published")
    showcase = as_list(db, "showcaseRequests")
    media_records = as_list(db, "media")
    telegram_links = as_list(db, "telegramLinks")
    telegram_connected = as_list(db, "telegramConnected")
    issue_reports = as_list(db, "issueReports")
    password_resets = as_list(db, "passwordResets")
    email_verifications = as_list(db, "emailVerifications")
    reviewer_invites = as_list(db, "reviewerInvites")
    admin_log = as_list(db, "adminLog")

    collect_references(auditor, sessions, users, "sessions", "Session")
    collect_references(auditor, sync, users, "sync", "Settings backup")
    collect_references(auditor, notifications, users, "notifications", "Notification")
    collect_references(auditor, telegram_links, users, "telegramLinks", "Telegram link")
    collect_references(auditor, telegram_connected, users, "telegramConnected", "Telegram connection")
    collect_references(auditor, password_resets, users, "passwordResets", "Password reset")
    collect_references(auditor, email_verifications, users, "emailVerifications", "Email verification")
    collect_references(auditor, reviewer_invites, users, "reviewerInvites", "Reviewer invite")
    collect_references(auditor, admin_log, users, "adminLog", "Action log")

    saved_user_ids: Dict[Tuple[str, str], int] = {}
    saved_by_ext: Counter = Counter()
    for row in saved:
        if not is_object(row):
            auditor.add("saved.record", "error", "A saved-list row is not an object.", repr(row)[:80])
            continue
        user_id = row.get("userId")
        ext_id = row.get("extId")
        if isinstance(user_id, str) and user_id and user_id not in users:
            auditor.add("saved.user", "error", "A saved-list row points to an account that is not in the backup.", f"userId={user_id}")
        if not isinstance(ext_id, str) or not ext_id:
            auditor.add("saved.ext", "error", "A saved-list row has no extension id.", f"userId={user_id}")
            continue
        saved_by_ext[ext_id] += 1
        if isinstance(user_id, str):
            pair = (user_id, ext_id)
            saved_user_ids[pair] = saved_user_ids.get(pair, 0) + 1
            if saved_user_ids[pair] == 2:
                auditor.add("saved.duplicate", "warning", "An account saved the same extension more than once.", f"{user_id}: {ext_id}")

    connected_by_ext: Counter = Counter()
    for row in telegram_connected:
        if is_object(row) and isinstance(row.get("extId"), str) and row["extId"]:
            connected_by_ext[row["extId"]] += 1

    submissions_by_ref: Dict[str, Dict[str, Any]] = {}
    for index, sub in enumerate(submissions):
        if not is_object(sub):
            auditor.add("submissions.record", "error", "A submission record is not an object.", f"index={index}")
            continue
        ref = sub.get("ref")
        if not isinstance(ref, str) or not ref:
            auditor.add("submissions.ref", "error", "A submission has no reference.", f"index={index}")
        elif ref in submissions_by_ref:
            auditor.add("submissions.duplicate_ref", "error", "Two submissions have the same reference.", ref)
        else:
            submissions_by_ref[ref] = sub
        user_id = sub.get("userId")
        if not isinstance(user_id, str) or user_id not in users:
            auditor.add("submissions.owner", "error", "A submission points to an owner account that is not in the backup.", f"ref={ref or '?'} owner={user_id!r}")
        status = sub.get("status")
        if status not in SUBMISSION_STATUSES:
            auditor.add("submissions.status", "warning", "A submission has an unknown status.", f"ref={ref or '?'} status={status!r}")
        for label, owner_code in (("name", "text"), ("pitch", "text"), ("link", "text")):
            value = sub.get(label)
            if value is not None and not isinstance(value, str):
                auditor.add(f"submissions.{owner_code}", "warning", f"A submission has a non-text {label} field.", f"ref={ref or '?'}")

    published_by_id: Dict[str, Dict[str, Any]] = {}
    published_by_ref: Dict[str, Dict[str, Any]] = {}
    for index, pub in enumerate(published):
        if not is_object(pub):
            auditor.add("published.record", "error", "A live listing record is not an object.", f"index={index}")
            continue
        pub_id = pub.get("id")
        ref = pub.get("ref")
        if not isinstance(pub_id, str) or not pub_id:
            auditor.add("published.id", "error", "A live listing has no id.", f"index={index}")
            continue
        if pub_id in published_by_id:
            auditor.add("published.duplicate_id", "error", "Two live listings have the same id.", pub_id)
            continue
        published_by_id[pub_id] = pub
        if isinstance(ref, str) and ref:
            published_by_ref[ref] = pub
            expected = f"c-{ref.lower()}"
            if pub_id != expected:
                auditor.add("published.id_mismatch", "warning", "A live listing id does not match its submission reference.", f"{pub_id} != {expected}")
            if ref not in submissions_by_ref:
                auditor.add("published.missing_submission", "error", "A live listing has no matching submission record.", f"{pub_id} ref={ref}")
            elif submissions_by_ref[ref].get("status") != "approved":
                auditor.add("published.status_mismatch", "warning", "A live listing matches a submission that is not approved.", f"{pub_id} ref={ref}")
        else:
            auditor.add("published.ref", "error", "A live listing has no submission reference.", pub_id)

    for sub in submissions:
        if is_object(sub) and sub.get("status") == "approved":
            ref = sub.get("ref")
            if isinstance(ref, str) and ref and ref not in published_by_ref:
                auditor.add("submissions.missing_published", "warning", "An approved submission has no live listing.", ref)

    showcase_refs: Dict[str, int] = {}
    for index, request in enumerate(showcase):
        if not is_object(request):
            auditor.add("showcase.record", "error", "A showcase update is not an object.", f"index={index}")
            continue
        sub_ref = request.get("submissionRef")
        req_ref = request.get("ref")
        if not isinstance(sub_ref, str) or sub_ref not in submissions_by_ref:
            auditor.add("showcase.submission", "error", "A showcase update points to a submission that is not in the backup.", f"ref={req_ref!r} submissionRef={sub_ref!r}")
        user_id = request.get("userId")
        if isinstance(user_id, str) and user_id and user_id not in users:
            auditor.add("showcase.user", "error", "A showcase update points to an account that is not in the backup.", f"userId={user_id}")
        if isinstance(req_ref, str) and req_ref:
            showcase_refs[req_ref] = showcase_refs.get(req_ref, 0) + 1
            if req_ref in submissions_by_ref:
                auditor.add("showcase.duplicate_ref", "error", "A showcase update uses the same reference as a submission.", req_ref)
            if showcase_refs[req_ref] == 2:
                auditor.add("showcase.duplicate_ref", "error", "Two showcase updates have the same reference.", req_ref)

    media_records_by_name: Dict[str, Dict[str, Any]] = {}
    for index, row in enumerate(media_records):
        if not is_object(row):
            auditor.add("media.record", "error", "An uploaded media record is not an object.", f"index={index}")
            continue
        filename = row.get("filename")
        if not isinstance(filename, str) or not SAFE_MEDIA_FILE_RE.match(filename):
            auditor.add("media.name", "error", "An uploaded media record has an invalid file name.", str(filename)[:80])
            continue
        if filename in media_records_by_name:
            auditor.add("media.duplicate_record", "warning", "Two uploaded media records have the same file name.", filename)
        media_records_by_name[filename] = row
        owner = row.get("userId")
        if isinstance(owner, str) and owner and owner not in users:
            auditor.add("media.owner", "error", "An uploaded media record points to an account that is not in the backup.", f"{filename}: userId={owner}")
        size = row.get("size")
        if not isinstance(size, (int, float)) or isinstance(size, bool) or size <= 0:
            auditor.add("media.size", "warning", "An uploaded media record has no valid size.", filename)

    referenced_media: Counter = Counter()

    def check_media_rows(rows: Iterable[Any], where: str) -> None:
        for item in rows:
            if not is_object(item):
                continue
            filename = media_name_from_url(item.get("url"))
            if not filename:
                continue
            referenced_media[filename] += 1
            if not SAFE_MEDIA_FILE_RE.match(filename):
                auditor.add("media.reference_name", "error", f"A listing in {where} points to an invalid media file name.", filename)
                continue
            if store.media_files is not None and filename not in store.media_files:
                auditor.add("media.reference_missing", "error", f"A listing in {where} points to a media file that is not in the backup.", filename)

    for sub in submissions:
        if is_object(sub):
            check_media_rows(sub.get("media") if isinstance(sub.get("media"), list) else [], "submissions")
    for pub in published:
        if is_object(pub):
            check_media_rows(pub.get("media") if isinstance(pub.get("media"), list) else [], "live listings")
    for request in showcase:
        if is_object(request):
            check_media_rows(request.get("media") if isinstance(request.get("media"), list) else [], "showcase updates")
            check_media_rows(request.get("previousMedia") if isinstance(request.get("previousMedia"), list) else [], "showcase updates")

    if store.media_files is not None:
        for filename in media_records_by_name:
            if filename not in store.media_files:
                auditor.add("media.record_missing_file", "error", "The database lists an uploaded media file that is not in the backup.", filename)
        for filename in sorted(store.media_files):
            if filename not in media_records_by_name:
                auditor.add("media.file_without_record", "warning", "The backup holds a media file with no record in the database.", filename)

    stats = as_dict(db, "stats")
    for ext_id, entry in stats.items():
        if ext_id not in published_by_id:
            auditor.add("stats.orphan", "warning", "Developer statistics exist for a listing that is not live.", str(ext_id))
            continue
        if not is_object(entry):
            auditor.add("stats.record", "error", "A developer statistics entry is not an object.", str(ext_id))
            continue
        total = entry.get("total")
        if total is not None and not is_object(total):
            auditor.add("stats.total", "error", "A developer statistics total is not an object.", str(ext_id))
        elif is_object(total):
            for field_name in ("views", "adds", "connects"):
                value = total.get(field_name, 0)
                if not isinstance(value, (int, float)) or isinstance(value, bool) or value < 0:
                    auditor.add("stats.value", "warning", "A developer statistics total has an invalid number.", f"{ext_id}.{field_name}={value!r}")
        daily = entry.get("daily")
        if daily is not None and not is_object(daily):
            auditor.add("stats.daily", "warning", "A developer statistics daily table is not an object.", str(ext_id))

    for row in issue_reports:
        if is_object(row):
            user_id = row.get("userId")
            if isinstance(user_id, str) and user_id and user_id not in users:
                auditor.add("issueReports.user", "error", "A bug report points to an account that is not in the backup.", f"userId={user_id}")

    if as_dict(db, "compat").get("checks"):
        compat_checks = as_dict(db, "compat").get("checks")
        if not is_object(compat_checks):
            auditor.add("schema.compat_checks", "error", "Compatibility checks are not an object.")
    if as_dict(db, "compat").get("clients") is not None and not is_object(as_dict(db, "compat").get("clients")):
        auditor.add("schema.compat_clients", "error", "Compatibility clients are not an object.")

    counts = {
        "users": len(users_list),
        "admins": sum(1 for u in users_list if is_object(u) and u.get("role") == "admin"),
        "sessions": len(sessions),
        "saved": len(saved),
        "submissions": len(submissions),
        "live": len(published),
        "showcaseUpdates": len(showcase),
        "media": len(store.media_files) if store.media_files is not None else len(media_records),
        "mediaRecords": len(media_records),
        "issueReports": len(issue_reports),
        "notifications": len(notifications),
    }
    return finish_audit(store, auditor, counts)


def finish_audit(store: StoreData, auditor: Auditor, counts: Dict[str, int]) -> Dict[str, Any]:
    errors = auditor.error_count
    warnings = auditor.warning_count
    return {
        "ok": errors == 0,
        "source": store.source,
        "sourceType": store.source_type,
        "counts": counts,
        "errors": errors,
        "warnings": warnings,
        "issues": auditor.issues,
    }


def listing_rows(store: StoreData, include_emails: bool = False) -> List[Dict[str, Any]]:
    db = store.db
    users = {u.get("id"): u for u in as_list(db, "users") if is_object(u)}
    submissions = {s.get("ref"): s for s in as_list(db, "submissions") if is_object(s) and isinstance(s.get("ref"), str)}
    stats = as_dict(db, "stats")
    saved_by_ext: Counter = Counter()
    for row in as_list(db, "saved"):
        if is_object(row) and isinstance(row.get("extId"), str):
            saved_by_ext[row["extId"]] += 1
    connected_by_ext: Counter = Counter()
    for row in as_list(db, "telegramConnected"):
        if is_object(row) and isinstance(row.get("extId"), str):
            connected_by_ext[row["extId"]] += 1

    rows: List[Dict[str, Any]] = []
    for pub in as_list(db, "published"):
        if not is_object(pub):
            continue
        pub_id = text(pub.get("id"))
        ref = text(pub.get("ref"))
        sub = submissions.get(ref, {})
        owner_id = text(sub.get("userId"))
        owner = users.get(owner_id) if owner_id else None
        entry = stats.get(pub_id) if is_object(stats.get(pub_id)) else {}
        total = entry.get("total") if is_object(entry.get("total")) else {}
        scan = sub.get("scan") if is_object(sub.get("scan")) else {}
        row: Dict[str, Any] = {
            "id": pub_id,
            "ref": ref,
            "name": text(pub.get("name")),
            "category": text(pub.get("category")),
            "pitch": text(pub.get("pitch")),
            "link": text(pub.get("link")),
            "publishedAt": text(pub.get("publishedAt")),
            "owner": text(sub.get("builderName")) or (text(owner.get("name")) if owner else ""),
            "views": number(total.get("views")),
            "adds": number(total.get("adds")),
            "connects": number(total.get("connects")),
            "saved": saved_by_ext.get(pub_id, 0),
            "connected": connected_by_ext.get(pub_id, 0),
            "media": len(pub.get("media")) if isinstance(pub.get("media"), list) else 0,
            "scanStatus": text(scan.get("status")),
            "scanRisk": number(scan.get("riskScore")),
        }
        if include_emails:
            row["ownerEmail"] = text(sub.get("builderEmail")) or (text(owner.get("email")) if owner else "")
        rows.append(row)
    rows.sort(key=lambda item: (item["publishedAt"], item["id"]), reverse=True)
    return rows


def number(value: Any) -> int:
    if isinstance(value, bool):
        return 0
    if isinstance(value, (int, float)) and value >= 0:
        return int(value)
    return 0


def export_listings(store: StoreData, fmt: str, out_path: str, include_emails: bool) -> Dict[str, Any]:
    rows = listing_rows(store, include_emails=include_emails)
    if fmt == "json":
        payload: Dict[str, Any] = {
            "format": "teleforge-listings",
            "formatVersion": 1,
            "listings": rows,
        }
        output = json.dumps(payload, indent=2, ensure_ascii=False) + "\n"
    else:
        columns = list(EXPORT_COLUMNS)
        if include_emails:
            columns.insert(columns.index("owner") + 1, "ownerEmail")
        buffer = io.StringIO()
        writer = csv.DictWriter(buffer, fieldnames=columns, extrasaction="ignore", lineterminator="\n")
        writer.writeheader()
        for row in rows:
            writer.writerow(row)
        output = buffer.getvalue()
    if out_path != "-":
        try:
            Path(out_path).write_text(output, encoding="utf-8")
        except OSError as exc:
            raise StoreError(f"Could not write {out_path}: {exc.strerror or exc}") from exc
    return {"ok": True, "listings": len(rows), "format": fmt, "out": out_path, "emails": include_emails, "output": output}


def empty_redaction_counts() -> Dict[str, int]:
    return {
        "accounts": 0,
        "sessions": 0,
        "passwordResets": 0,
        "emailVerifications": 0,
        "reviewerInvites": 0,
        "telegramLinks": 0,
        "telegramConnections": 0,
        "telegramTickets": 0,
        "reviewerLogins": 0,
        "emails": 0,
        "signingKey": 0,
    }


def redact_row_fields(row: Dict[str, Any], fields: Sequence[str], placeholder: str) -> bool:
    changed = False
    for field_name in fields:
        if field_name not in row:
            continue
        value = row[field_name]
        if value is None or value == "" or value == placeholder:
            continue
        row[field_name] = placeholder
        changed = True
    return changed


def is_email_field(key: str) -> bool:
    lowered = key.lower()
    return lowered == "email" or lowered.endswith("email")


def scrub_emails(value: Any, counts: Dict[str, int]) -> Any:
    if isinstance(value, dict):
        out: Dict[str, Any] = {}
        for key, item in value.items():
            if isinstance(key, str) and key.lower() == "emails" and isinstance(item, list):
                cleaned = []
                for entry in item:
                    if isinstance(entry, str) and entry and entry != REDACTED_EMAIL:
                        cleaned.append(REDACTED_EMAIL)
                        counts["emails"] += 1
                    else:
                        cleaned.append(scrub_emails(entry, counts))
                out[key] = cleaned
                continue
            if isinstance(key, str) and is_email_field(key):
                if isinstance(item, str):
                    if item and item != REDACTED_EMAIL:
                        out[key] = REDACTED_EMAIL
                        counts["emails"] += 1
                    else:
                        out[key] = item
                    continue
                if isinstance(item, list):
                    cleaned = []
                    for entry in item:
                        if isinstance(entry, str) and entry and entry != REDACTED_EMAIL:
                            cleaned.append(REDACTED_EMAIL)
                            counts["emails"] += 1
                        else:
                            cleaned.append(scrub_emails(entry, counts))
                    out[key] = cleaned
                    continue
            out[key] = scrub_emails(item, counts)
        return out
    if isinstance(value, list):
        return [scrub_emails(item, counts) for item in value]
    if isinstance(value, str):
        cleaned, replaced = EMAIL_RE.subn(REDACTED_EMAIL, value)
        counts["emails"] += replaced
        return cleaned
    return value


def redact_store_db(db: Dict[str, Any]) -> Tuple[Dict[str, Any], Dict[str, int]]:
    redacted = copy.deepcopy(db)
    counts = empty_redaction_counts()
    for user in as_list(redacted, "users"):
        if is_object(user) and redact_row_fields(
            user, ("salt", "hash", "password", "passwordHash", "plainPassword"), REDACTED_PASSWORD
        ):
            counts["accounts"] += 1
    for row in as_list(redacted, "sessions"):
        if is_object(row) and redact_row_fields(row, ("tokenHash", "sessionHash", "token"), REDACTED_SESSION):
            counts["sessions"] += 1
    for row in as_list(redacted, "passwordResets"):
        if is_object(row) and redact_row_fields(row, ("tokenHash", "token", "code", "resetCode"), REDACTED_CODE):
            counts["passwordResets"] += 1
    for row in as_list(redacted, "emailVerifications"):
        if is_object(row) and redact_row_fields(row, ("tokenHash", "token", "code", "verificationCode"), REDACTED_CODE):
            counts["emailVerifications"] += 1
    for row in as_list(redacted, "reviewerInvites"):
        if is_object(row) and redact_row_fields(row, ("tokenHash", "token", "code", "inviteCode"), REDACTED_CODE):
            counts["reviewerInvites"] += 1
    for row in as_list(redacted, "telegramLinks"):
        if is_object(row) and redact_row_fields(row, ("tgId", "username", "name"), REDACTED_TELEGRAM):
            counts["telegramLinks"] += 1
    for row in as_list(redacted, "telegramConnected"):
        if is_object(row) and redact_row_fields(row, ("tgId",), REDACTED_TELEGRAM):
            counts["telegramConnections"] += 1
    for row in as_list(redacted, "telegramTickets"):
        if is_object(row) and redact_row_fields(row, ("ticket", "token", "code"), REDACTED_CODE):
            counts["telegramTickets"] += 1
    for row in as_list(redacted, "reviewerLogins"):
        if is_object(row) and redact_row_fields(row, ("challengeHash", "codeHash", "code"), REDACTED_CODE):
            counts["reviewerLogins"] += 1
    if "signingKey" in redacted:
        signing_key = redacted.get("signingKey")
        if signing_key is not None and signing_key != "" and signing_key != REDACTED_SIGNING_KEY:
            redacted["signingKey"] = REDACTED_SIGNING_KEY
            counts["signingKey"] += 1
    redacted = scrub_emails(redacted, counts)
    return redacted, counts


def redact_write_json(db: Dict[str, Any], out_path: Path) -> None:
    temp_path: Optional[Path] = None
    try:
        fd, temp_name = tempfile.mkstemp(prefix=f".{out_path.name}.", suffix=".tmp", dir=str(out_path.parent))
        os.close(fd)
        temp_path = Path(temp_name)
        temp_path.write_text(json.dumps(db, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        os.replace(temp_path, out_path)
        temp_path = None
    except OSError as exc:
        raise StoreError(f"Could not write {out_path}: {exc.strerror or exc}") from exc
    finally:
        if temp_path is not None:
            try:
                temp_path.unlink()
            except OSError:
                pass


def redact_write_tar(store: StoreData, db: Dict[str, Any], out_path: Path) -> int:
    temp_path: Optional[Path] = None
    try:
        fd, temp_name = tempfile.mkstemp(prefix=f".{out_path.name}.", suffix=".tmp", dir=str(out_path.parent))
        os.close(fd)
        temp_path = Path(temp_name)
        stamp = int(store.created_at) if store.created_at and store.created_at > 0 else int(time.time())
        media_names = set((store.media_files or {}).keys())
        copied: set = set()
        with tarfile.open(temp_path, "w", format=tarfile.USTAR_FORMAT) as archive:
            raw = json.dumps(db, ensure_ascii=False).encode("utf-8")
            info = tarfile.TarInfo("db.json")
            info.size = len(raw)
            info.mode = 0o644
            info.mtime = stamp
            archive.addfile(info, io.BytesIO(raw))
            if store.source_type == "tar":
                with tarfile.open(store.source, "r:*") as source_archive:
                    for member in source_archive.getmembers():
                        normalized = member.name[2:] if member.name.startswith("./") else member.name
                        if not member.isfile() or not normalized.startswith("media/"):
                            continue
                        name = normalized[len("media/") :]
                        if name not in media_names or name in copied:
                            continue
                        handle = source_archive.extractfile(member)
                        if handle is None:
                            continue
                        media_info = tarfile.TarInfo(f"media/{name}")
                        media_info.size = member.size
                        media_info.mode = 0o644
                        media_info.mtime = member.mtime if member.mtime > 0 else stamp
                        archive.addfile(media_info, handle)
                        copied.add(name)
            elif store.source_type == "directory":
                media_dir = Path(store.source) / "media"
                for name in sorted(media_names):
                    media_path = media_dir / name
                    stat = media_path.stat()
                    media_info = tarfile.TarInfo(f"media/{name}")
                    media_info.size = stat.st_size
                    media_info.mode = 0o644
                    media_info.mtime = int(stat.st_mtime) if stat.st_mtime > 0 else stamp
                    with media_path.open("rb") as handle:
                        archive.addfile(media_info, handle)
                    copied.add(name)
        os.replace(temp_path, out_path)
        temp_path = None
        return len(copied)
    except (OSError, tarfile.TarError) as exc:
        raise StoreError(f"Could not write {out_path}: {exc}") from exc
    finally:
        if temp_path is not None:
            try:
                temp_path.unlink()
            except OSError:
                pass


def redact_backup(source: str, out_path: str) -> Dict[str, Any]:
    store = load_source(source)
    if not out_path or out_path == "-":
        raise StoreError("Give an output file that ends in .tar or .json.")
    output = Path(out_path)
    suffix = output.suffix.lower()
    if suffix not in (".tar", ".json"):
        raise StoreError("Output file must end in .tar or .json.")
    protected_sources = (
        [Path(store.source)]
        if store.source_type in ("tar", "json")
        else [Path(store.source) / "db.json"]
    )
    if any(output.resolve() == item.resolve() for item in protected_sources):
        raise StoreError("Output file must be different from the source backup.")
    db, counts = redact_store_db(store.db)
    if suffix == ".json":
        redact_write_json(db, output)
        media_count = 0
    else:
        media_count = redact_write_tar(store, db, output)
    return {
        "ok": True,
        "source": store.source,
        "out": str(output),
        "format": "tar" if suffix == ".tar" else "json",
        "mediaFiles": media_count,
        "redacted": counts,
    }


def print_redact(result: Dict[str, Any]) -> None:
    print(f"Redacted copy written: {result['out']}")
    print(f"  Source: {result['source']}")
    if result["format"] == "tar":
        print(f"  Media files copied unchanged: {result['mediaFiles']}")
    else:
        print("  Media files: not included in a JSON copy")
    labels = [
        ("accounts with password hashes", "accounts"),
        ("session hashes", "sessions"),
        ("password reset codes", "passwordResets"),
        ("email verification codes", "emailVerifications"),
        ("reviewer invite codes", "reviewerInvites"),
        ("Telegram links", "telegramLinks"),
        ("Telegram connections", "telegramConnections"),
        ("Telegram tickets", "telegramTickets"),
        ("reviewer sign-in codes", "reviewerLogins"),
        ("email addresses", "emails"),
        ("signing key", "signingKey"),
    ]
    redacted = result["redacted"]
    print("  Redacted values:")
    for label, key in labels:
        print(f"    {label}: {redacted.get(key, 0)}")


def index_by(rows: List[Any], key: str) -> Dict[str, Dict[str, Any]]:
    out: Dict[str, Dict[str, Any]] = {}
    for row in rows:
        if is_object(row) and isinstance(row.get(key), str) and row[key]:
            out.setdefault(row[key], row)
    return out


def changed_fields(before: Dict[str, Any], after: Dict[str, Any], fields: Sequence[str]) -> List[str]:
    changed: List[str] = []
    for field_name in fields:
        left = before.get(field_name)
        right = after.get(field_name)
        if left != right:
            changed.append(field_name)
    return changed


def diff_stores(old: StoreData, new: StoreData) -> Dict[str, Any]:
    old_db, new_db = old.db, new.db
    count_keys = ["users", "sessions", "saved", "submissions", "published", "showcaseRequests", "media", "issueReports", "notifications", "telegramConnected"]
    counts: Dict[str, Dict[str, int]] = {}
    for key in count_keys:
        before = len(as_list(old_db, key))
        after = len(as_list(new_db, key))
        counts[key] = {"before": before, "after": after, "delta": after - before}

    old_users = index_by(as_list(old_db, "users"), "id")
    new_users = index_by(as_list(new_db, "users"), "id")
    user_fields = ("name", "email", "role", "suspended", "emailVerifiedAt")
    users_diff = {
        "added": [{"id": uid, "email": text(new_users[uid].get("email")), "name": text(new_users[uid].get("name"))} for uid in sorted(set(new_users) - set(old_users))],
        "removed": [{"id": uid, "email": text(old_users[uid].get("email")), "name": text(old_users[uid].get("name"))} for uid in sorted(set(old_users) - set(new_users))],
        "changed": [],
    }
    for uid in sorted(set(old_users) & set(new_users)):
        fields = changed_fields(old_users[uid], new_users[uid], user_fields)
        if old_users[uid].get("hash") != new_users[uid].get("hash"):
            fields.append("password")
        if fields:
            users_diff["changed"].append({"id": uid, "email": text(new_users[uid].get("email")), "fields": fields})

    old_pub = index_by(as_list(old_db, "published"), "id")
    new_pub = index_by(as_list(new_db, "published"), "id")
    listing_fields = ("ref", "name", "category", "pitch", "link", "publishedAt")
    listings_diff = {
        "added": [{"id": pid, "name": text(new_pub[pid].get("name")), "ref": text(new_pub[pid].get("ref"))} for pid in sorted(set(new_pub) - set(old_pub))],
        "removed": [{"id": pid, "name": text(old_pub[pid].get("name")), "ref": text(old_pub[pid].get("ref"))} for pid in sorted(set(old_pub) - set(new_pub))],
        "changed": [],
    }
    for pid in sorted(set(old_pub) & set(new_pub)):
        fields = changed_fields(old_pub[pid], new_pub[pid], listing_fields)
        old_media = old_pub[pid].get("media") if isinstance(old_pub[pid].get("media"), list) else []
        new_media = new_pub[pid].get("media") if isinstance(new_pub[pid].get("media"), list) else []
        if old_media != new_media:
            fields.append("media")
        if fields:
            listings_diff["changed"].append({"id": pid, "name": text(new_pub[pid].get("name")), "fields": fields})

    old_subs = index_by(as_list(old_db, "submissions"), "ref")
    new_subs = index_by(as_list(new_db, "submissions"), "ref")
    subs_diff = {
        "added": [{"ref": ref, "name": text(new_subs[ref].get("name")), "status": text(new_subs[ref].get("status"))} for ref in sorted(set(new_subs) - set(old_subs))],
        "removed": [{"ref": ref, "name": text(old_subs[ref].get("name")), "status": text(old_subs[ref].get("status"))} for ref in sorted(set(old_subs) - set(new_subs))],
        "statusChanged": [],
    }
    for ref in sorted(set(old_subs) & set(new_subs)):
        before_status = text(old_subs[ref].get("status"))
        after_status = text(new_subs[ref].get("status"))
        if before_status != after_status:
            subs_diff["statusChanged"].append({"ref": ref, "name": text(new_subs[ref].get("name")), "from": before_status, "to": after_status})

    media_diff: Dict[str, Any] = {"added": [], "removed": []}
    if old.media_files is not None or new.media_files is not None:
        old_media_files = set((old.media_files or {}).keys())
        new_media_files = set((new.media_files or {}).keys())
        media_diff["added"] = sorted(new_media_files - old_media_files)
        media_diff["removed"] = sorted(old_media_files - new_media_files)

    return {
        "ok": True,
        "old": old.source,
        "new": new.source,
        "counts": counts,
        "users": users_diff,
        "listings": listings_diff,
        "submissions": subs_diff,
        "media": media_diff,
    }


def print_audit(result: Dict[str, Any]) -> None:
    counts = result.get("counts") or {}
    print(f"TeleForge store audit: {result['source']}")
    if counts:
        print(
            "  "
            + " | ".join(
                f"{label}: {counts.get(key, 0)}"
                for key, label in (
                    ("users", "accounts"),
                    ("admins", "reviewers"),
                    ("live", "live listings"),
                    ("submissions", "submissions"),
                    ("media", "media files"),
                    ("issueReports", "bug reports"),
                )
            )
        )
    for issue in result["issues"]:
        severity = issue["severity"].upper().ljust(7)
        line = f"  {severity} {issue['code']} [{issue['count']}]: {issue['message']}"
        print(line)
        for sample in issue.get("samples", []):
            print(f"          - {sample}")
    if result["errors"]:
        print(f"FAIL: {result['errors']} error(s), {result['warnings']} warning(s).")
    elif result["warnings"]:
        print(f"PASS with {result['warnings']} warning(s).")
    else:
        print("PASS: no problems found.")


def print_diff(result: Dict[str, Any]) -> None:
    print(f"TeleForge store diff: {result['old']} -> {result['new']}")
    labels = (
        ("users", "accounts"),
        ("submissions", "submissions"),
        ("published", "live listings"),
        ("saved", "saved entries"),
        ("sessions", "signed-in sessions"),
        ("media", "uploaded media"),
        ("showcaseRequests", "showcase updates"),
        ("issueReports", "bug reports"),
        ("notifications", "notices"),
        ("telegramConnected", "Telegram connections"),
    )
    print("  Counts:")
    for key, label in labels:
        item = result["counts"][key]
        print(f"    {label}: {item['before']} -> {item['after']} ({item['delta']:+d})")
    sections = (
        ("Users", result["users"], ("id", "email", "fields")),
        ("Live listings", result["listings"], ("id", "name", "fields")),
        ("Submissions", result["submissions"], ("ref", "name", "status", "from", "to")),
    )
    for title, data, keys in sections:
        lines: List[str] = []
        for action in ("added", "removed", "changed", "statusChanged"):
            for item in data.get(action, []):
                detail = ", ".join(f"{key}={item[key]}" for key in keys if key in item)
                lines.append(f"    {action}: {detail}")
        print(f"  {title}:")
        if lines:
            print("\n".join(lines))
        else:
            print("    no changes")
    print("  Media files:")
    media_lines = [f"    added: {name}" for name in result["media"]["added"]]
    media_lines += [f"    removed: {name}" for name in result["media"]["removed"]]
    if media_lines:
        print("\n".join(media_lines))
    else:
        print("    no changes")


def iso_utc(epoch: Optional[float]) -> str:
    if epoch is None:
        return ""
    return datetime.fromtimestamp(epoch, tz=timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def format_age(seconds: float) -> str:
    if seconds < 60:
        return f"{int(seconds)} second{'s' if int(seconds) != 1 else ''}"
    if seconds < 3600:
        minutes = int(seconds // 60)
        return f"{minutes} minute{'s' if minutes != 1 else ''}"
    if seconds < 86400:
        return f"{seconds / 3600:.1f} hours"
    return f"{seconds / 86400:.1f} days"


def format_number(value: float) -> str:
    if float(value).is_integer():
        return str(int(value))
    return f"{value:g}"


def find_newest_backup(source: str) -> Path:
    """Return the given backup file, or the newest .tar/.json file in a backup folder."""
    path = Path(source)
    if not path.exists():
        raise StoreError(f"Source not found: {path}")
    if path.is_file():
        return path
    if not path.is_dir():
        raise StoreError(f"Source is not a file or directory: {path}")
    try:
        candidates = [
            child
            for child in path.iterdir()
            if child.is_file()
            and not child.name.startswith(".")
            and child.suffix.lower() in (".tar", ".json")
        ]
    except OSError as exc:
        raise StoreError(f"Could not list backup folder {path}: {exc.strerror or exc}") from exc
    if not candidates:
        raise StoreError(f"No .tar or .json backup files found in {path}")
    return max(candidates, key=lambda child: (child.stat().st_mtime, child.name))


def check_age(store: StoreData, backup_path: Path, max_age_hours: float, now: float) -> Dict[str, Any]:
    created = store.created_at if store.created_at is not None else file_mtime(backup_path)
    limit_seconds = max_age_hours * 3600
    base: Dict[str, Any] = {
        "ok": False,
        "createdAt": iso_utc(created),
        "maxAgeHours": max_age_hours,
    }
    if created is None:
        base["message"] = "Could not read the backup creation time."
        return base
    age_seconds = max(0.0, now - created)
    base["ageSeconds"] = round(age_seconds, 3)
    base["ageHours"] = round(age_seconds / 3600, 3)
    ok = age_seconds <= limit_seconds
    base["ok"] = ok
    age_text = format_age(age_seconds)
    limit_text = f"{format_number(max_age_hours)} hour{'s' if max_age_hours != 1 else ''}"
    if ok:
        base["message"] = f"Backup is {age_text} old. The limit is {limit_text}. Created {base['createdAt']}."
    else:
        base["message"] = f"Backup is {age_text} old. The limit is {limit_text}. Make a new backup. Created {base['createdAt']}."
    return base


def free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


def http_request(
    port: int,
    method: str,
    path: str,
    body: Optional[bytes] = None,
    headers: Optional[Dict[str, str]] = None,
    timeout: float = 15.0,
) -> Tuple[int, Dict[str, str], bytes]:
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=timeout)
    try:
        conn.request(method, path, body=body, headers=headers or {})
        response = conn.getresponse()
        data = response.read()
        return response.status, {key.lower(): value for key, value in response.getheaders()}, data
    finally:
        conn.close()


def error_text_from_response(data: bytes, fallback: str) -> str:
    try:
        parsed = json.loads(data.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        return fallback
    if is_object(parsed) and isinstance(parsed.get("error"), str) and parsed["error"].strip():
        return parsed["error"].strip()
    return fallback


def stream_restore_request(
    port: int,
    cookie: str,
    store: StoreData,
    backup_path: Path,
    password: str,
    timeout: float,
    csrf_token: str = "",
) -> Tuple[int, Dict[str, str], bytes]:
    """Send a restore request to the local temporary server without loading a large archive into memory."""
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=timeout)
    file_handle = None
    try:
        if store.source_type == "tar":
            try:
                size = backup_path.stat().st_size
                file_handle = backup_path.open("rb")
            except OSError as exc:
                raise StoreError(f"Could not read backup for the restore test: {exc.strerror or exc}") from exc
            content_type = "application/x-tar"
            content_length = size
        else:
            payload = json.dumps({"backup": store.db}, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
            content_type = "application/json"
            content_length = len(payload)
        conn.putrequest("POST", "/api/admin/restore")
        conn.putheader("Accept", "application/json")
        conn.putheader("Content-Type", content_type)
        conn.putheader("Content-Length", str(content_length))
        conn.putheader("Cookie", cookie)
        conn.putheader("X-Requested-With", "telestore")
        conn.putheader("X-Confirm-Password", password)
        if csrf_token:
            conn.putheader("X-CSRF-Token", csrf_token)
        conn.endheaders()
        if file_handle is not None:
            while True:
                chunk = file_handle.read(1024 * 1024)
                if not chunk:
                    break
                conn.send(chunk)
        else:
            conn.send(payload)
        response = conn.getresponse()
        data = response.read()
        return response.status, {key.lower(): value for key, value in response.getheaders()}, data
    finally:
        if file_handle is not None:
            file_handle.close()
        conn.close()


def seed_restore_probe(data_dir: Path) -> Dict[str, str]:
    """Make a throwaway reviewer for the temporary server and return its sign-in details."""
    token = secrets.token_hex(8)
    password = secrets.token_urlsafe(24)
    salt = secrets.token_hex(16)
    password_hash = hashlib.scrypt(
        password.encode("utf-8"), salt=salt.encode("utf-8"), n=16384, r=8, p=1, dklen=64
    ).hex()
    now = iso_utc(time.time())
    probe = {
        "id": f"usr_restore_probe_{token}",
        "name": "Restore Check",
        "email": f"restore-check-{token}@teleforge.test",
        "role": "admin",
        "salt": salt,
        "hash": password_hash,
        "emailVerifiedAt": now,
        "createdAt": now,
    }
    seed_db = {"users": [probe], "sessions": [], "saved": [], "submissions": [], "published": [], "adminLog": []}
    data_dir.mkdir(parents=True, exist_ok=True)
    (data_dir / "db.json").write_text(json.dumps(seed_db), encoding="utf-8")
    return {"id": probe["id"], "email": probe["email"], "password": password}


def read_log_tail(log_path: Path) -> str:
    try:
        content = log_path.read_text(encoding="utf-8", errors="replace").strip()
    except OSError:
        return ""
    if not content:
        return ""
    lines = content.splitlines()[-8:]
    return " Server log: " + " | ".join(line.strip() for line in lines if line.strip())[:600]


def reviewer_code_from_log(log_path: Path, email: str, timeout: float = 5.0) -> str:
    """Read the reviewer one-time code that the temporary server writes to its log when mail is off."""
    pattern = re.compile(rf"Reviewer sign-in code for {re.escape(email)}: (\d{{6}})", re.I)
    deadline = time.monotonic() + timeout
    while True:
        try:
            content = log_path.read_text(encoding="utf-8", errors="replace")
        except OSError:
            content = ""
        matches = pattern.findall(content)
        if matches:
            return matches[-1]
        if time.monotonic() >= deadline:
            return ""
        time.sleep(0.05)


def run_restore_test(
    store: StoreData,
    backup_path: Path,
    server_dir: Optional[str],
    node_bin: Optional[str],
    timeout_seconds: float,
) -> Dict[str, Any]:
    project_dir = Path(server_dir).resolve() if server_dir else Path(__file__).resolve().parent.parent
    if not (project_dir / "server.js").is_file():
        raise StoreError(f"Could not find server.js in {project_dir}. Use --server-dir to point at the TeleForge folder.")
    node = node_bin or os.environ.get("NODE") or "node"
    if shutil.which(node) is None:
        raise StoreError(f"Node.js was not found ({node}). Install Node.js 18 or newer, or use --node.")

    port = free_port()
    started = time.monotonic()
    temp = tempfile.TemporaryDirectory(prefix="teleforge-restore-check-")
    process: Optional[subprocess.Popen] = None
    log_handle = None
    log_path = Path(temp.name) / "server.log"
    data_dir = Path(temp.name) / "data"
    try:
        probe = seed_restore_probe(data_dir)
        env = dict(os.environ)
        env.update(
            {
                "DATA_DIR": str(data_dir),
                "PORT": str(port),
                "HOST": "127.0.0.1",
                "PUBLIC_URL": f"http://127.0.0.1:{port}",
                "COOKIE_SECURE": "0",
                "TRUST_PROXY": "",
                "ADMIN_EMAILS": "",
                "TELEGRAM_BOT_TOKEN": "",
                "TELEGRAM_WEBHOOK_URL": "",
                "TELEGRAM_WEBHOOK_SECRET": "",
                "TELEGRAM_POLLING": "",
                "GEMINI_API_KEY": "",
                "AI_REVIEW_API_KEY": "",
                "MAIL_HOST": "",
            }
        )
        log_handle = log_path.open("w", encoding="utf-8")
        try:
            process = subprocess.Popen(
                [node, "server.js"],
                cwd=str(project_dir),
                env=env,
                stdout=log_handle,
                stderr=subprocess.STDOUT,
                text=True,
            )
        except OSError as exc:
            raise StoreError(f"Could not start the temporary server: {exc.strerror or exc}") from exc

        startup_deadline = time.monotonic() + min(15.0, timeout_seconds)
        ready = False
        while time.monotonic() < startup_deadline:
            if process.poll() is not None:
                raise StoreError(
                    f"The temporary server stopped during startup (exit code {process.returncode}).{read_log_tail(log_path)}"
                )
            try:
                status, _headers, _data = http_request(port, "GET", "/api/health", timeout=2.0)
                if status == 200:
                    ready = True
                    break
            except (OSError, http.client.HTTPException):
                pass
            time.sleep(0.1)
        if not ready:
            raise StoreError(
                f"The temporary server did not answer on port {port} within {format_number(min(15.0, timeout_seconds))} seconds.{read_log_tail(log_path)}"
            )

        login_body = json.dumps({"email": probe["email"], "password": probe["password"], "timezone": "UTC"}).encode("utf-8")
        try:
            status, headers, data = http_request(
                port,
                "POST",
                "/api/auth/login",
                body=login_body,
                headers={"Accept": "application/json", "Content-Type": "application/json", "X-Requested-With": "telestore"},
                timeout=timeout_seconds,
            )
        except (OSError, http.client.HTTPException) as exc:
            raise StoreError(f"Could not sign in to the temporary server: {exc}") from exc
        if status != 200:
            detail = error_text_from_response(data, f"HTTP {status}")
            raise StoreError(f"The temporary server refused the test reviewer sign-in: {detail}")
        try:
            login_payload = json.loads(data.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            login_payload = {}
        if is_object(login_payload) and login_payload.get("secondStep") == "email":
            code = reviewer_code_from_log(log_path, probe["email"])
            if not code:
                raise StoreError("The temporary server did not write the reviewer sign-in code to its log.")
            code_body = json.dumps(
                {"challenge": login_payload.get("challenge", ""), "code": code, "timezone": "UTC"}
            ).encode("utf-8")
            try:
                status, headers, data = http_request(
                    port,
                    "POST",
                    "/api/auth/login/code",
                    body=code_body,
                    headers={"Accept": "application/json", "Content-Type": "application/json", "X-Requested-With": "telestore"},
                    timeout=timeout_seconds,
                )
            except (OSError, http.client.HTTPException) as exc:
                raise StoreError(f"Could not finish the reviewer sign-in step on the temporary server: {exc}") from exc
            if status != 200:
                detail = error_text_from_response(data, f"HTTP {status}")
                raise StoreError(f"The temporary server refused the reviewer sign-in code: {detail}")
        match = re.search(r"ts_session=([^;]+)", headers.get("set-cookie", ""))
        if not match:
            raise StoreError("The temporary server did not return a sign-in cookie for the test reviewer.")
        cookie = f"ts_session={match.group(1)}"
        try:
            signed_in = json.loads(data.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            signed_in = {}
        csrf_token = signed_in.get("csrfToken", "") if is_object(signed_in) else ""

        try:
            status, _headers, data = stream_restore_request(port, cookie, store, backup_path, probe["password"], timeout_seconds, csrf_token)
        except (OSError, http.client.HTTPException) as exc:
            raise StoreError(f"The temporary server did not finish the restore: {exc}") from exc
        if status != 200:
            detail = error_text_from_response(data, f"HTTP {status}")
            raise StoreError(f"The temporary server rejected the backup (HTTP {status}): {detail}")
        try:
            panel = json.loads(data.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise StoreError("The temporary server returned an unreadable restore answer.") from exc
        if not is_object(panel) or not is_object(panel.get("restored")):
            raise StoreError("The temporary server did not report a completed restore.")

        expected_users = len(as_list(store.db, "users"))
        expected_live = len(as_list(store.db, "published"))
        expected_submissions = len(as_list(store.db, "submissions"))
        expected_reports = len(as_list(store.db, "issueReports"))
        expected_media = len(store.media_files or {}) if store.source_type == "tar" else None
        restored = panel["restored"]
        checks: List[Tuple[str, Any, Any]] = [
            ("accounts", restored.get("users"), expected_users + 1),
            ("live listings", restored.get("live"), expected_live),
            ("submissions", restored.get("submissions"), expected_submissions),
            ("bug reports", restored.get("reports"), expected_reports),
        ]
        if expected_media is not None:
            checks.append(("media files", restored.get("media"), expected_media))
        mismatches = [f"{label}: server reported {actual!r}, expected {expected!r}" for label, actual, expected in checks if actual != expected]
        if mismatches:
            raise StoreError("The restored counts do not match the backup: " + "; ".join(mismatches) + ".")

        try:
            status, _headers, data = http_request(
                port,
                "GET",
                "/api/admin/panel",
                headers={"Accept": "application/json", "Cookie": cookie},
                timeout=timeout_seconds,
            )
        except (OSError, http.client.HTTPException) as exc:
            raise StoreError(f"Could not read the admin panel after the restore test: {exc}") from exc
        if status != 200:
            detail = error_text_from_response(data, f"HTTP {status}")
            raise StoreError(f"The test reviewer could not open the admin panel after restore (HTTP {status}): {detail}")
        try:
            after = json.loads(data.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise StoreError("The temporary server returned an unreadable admin panel after restore.") from exc
        panel_users = [row for row in after.get("users", []) if is_object(row)] if is_object(after) and isinstance(after.get("users"), list) else []
        panel_live = [row for row in after.get("live", []) if is_object(row)] if is_object(after) and isinstance(after.get("live"), list) else []
        panel_user_ids = {row.get("id") for row in panel_users}
        backup_user_ids = {row.get("id") for row in as_list(store.db, "users") if is_object(row) and isinstance(row.get("id"), str)}
        missing_users = sorted(backup_user_ids - panel_user_ids)
        if probe["id"] not in panel_user_ids:
            raise StoreError("The test reviewer account was missing from the admin panel after restore.")
        if missing_users:
            raise StoreError(f"The admin panel after restore is missing {len(missing_users)} backup account(s): {', '.join(missing_users[:5])}.")
        if len(panel_users) != expected_users + 1:
            raise StoreError(f"The admin panel after restore lists {len(panel_users)} account(s), expected {expected_users + 1}.")
        panel_live_ids = {row.get("id") for row in panel_live}
        backup_live_ids = {row.get("id") for row in as_list(store.db, "published") if is_object(row) and isinstance(row.get("id"), str)}
        missing_live = sorted(backup_live_ids - panel_live_ids)
        if missing_live or len(panel_live) != expected_live:
            raise StoreError(f"The admin panel after restore does not list all {expected_live} live listing(s).")

        if expected_media is not None:
            media_dir = data_dir / "media"
            actual_media: Dict[str, int] = {}
            if media_dir.is_dir():
                for child in media_dir.iterdir():
                    if child.is_file():
                        actual_media[child.name] = child.stat().st_size
            expected_files = store.media_files or {}
            if actual_media != expected_files:
                missing = sorted(set(expected_files) - set(actual_media))
                extra = sorted(set(actual_media) - set(expected_files))
                wrong_size = sorted(name for name in set(expected_files) & set(actual_media) if expected_files[name] != actual_media[name])
                parts = []
                if missing:
                    parts.append(f"missing: {', '.join(missing[:5])}")
                if extra:
                    parts.append(f"unexpected: {', '.join(extra[:5])}")
                if wrong_size:
                    parts.append(f"wrong size: {', '.join(wrong_size[:5])}")
                raise StoreError("The restored media files do not match the backup (" + "; ".join(parts) + ").")

        duration_ms = int((time.monotonic() - started) * 1000)
        duration_text = f"{duration_ms / 1000:.1f} s" if duration_ms >= 1000 else f"{duration_ms} ms"
        restored_parts = [
            f"{expected_users} account{'s' if expected_users != 1 else ''} ({expected_users + 1} with the test reviewer)",
            f"{expected_live} live listing{'s' if expected_live != 1 else ''}",
            f"{expected_submissions} submission{'s' if expected_submissions != 1 else ''}",
            f"{expected_reports} bug report{'s' if expected_reports != 1 else ''}",
        ]
        if expected_media is not None:
            restored_parts.append(f"{expected_media} media file{'s' if expected_media != 1 else ''} with matching bytes")
        message = f"Temporary server restored {', '.join(restored_parts)} in {duration_text}."
        if expected_media is None:
            message += " JSON backups hold no media files."
        return {
            "ok": True,
            "restoreMode": "tar" if store.source_type == "tar" else "json",
            "durationMs": duration_ms,
            "expected": {
                "users": expected_users,
                "live": expected_live,
                "submissions": expected_submissions,
                "reports": expected_reports,
                "media": expected_media,
            },
            "restored": restored,
            "message": message,
        }
    finally:
        if process is not None and process.poll() is None:
            process.terminate()
            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                process.kill()
                try:
                    process.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    pass
        if log_handle is not None:
            log_handle.close()
        temp.cleanup()


def run_check(
    source: str,
    max_age_hours: float = 24.0,
    server_dir: Optional[str] = None,
    node_bin: Optional[str] = None,
    timeout_seconds: float = 60.0,
    now: Optional[float] = None,
) -> Dict[str, Any]:
    checked_at = time.time() if now is None else now
    result: Dict[str, Any] = {
        "ok": False,
        "source": source,
        "backup": None,
        "checkedAt": iso_utc(checked_at),
        "maxAgeHours": max_age_hours,
        "steps": {},
        "failures": [],
    }
    steps: Dict[str, Any] = result["steps"]
    failures: List[str] = result["failures"]

    def skipped(message: str) -> Dict[str, Any]:
        return {"ok": False, "skipped": True, "message": message}

    try:
        backup_path = find_newest_backup(source)
    except StoreError as exc:
        message = str(exc)
        steps["age"] = skipped(message)
        steps["audit"] = skipped("Skipped because no backup could be selected.")
        steps["restore"] = skipped("Skipped because no backup could be selected.")
        failures.append(message)
        return result

    result["backup"] = str(backup_path)
    try:
        store = load_source(str(backup_path))
    except StoreError as exc:
        message = str(exc)
        created = file_mtime(backup_path)
        age_failure = f"Could not read the backup to check its age: {message}"
        steps["age"] = {
            "ok": False,
            "createdAt": iso_utc(created),
            "maxAgeHours": max_age_hours,
            "message": age_failure,
        }
        steps["audit"] = skipped("Skipped because the backup could not be read.")
        steps["restore"] = skipped("Skipped because the backup could not be read.")
        failures.append(age_failure)
        return result

    age_result = check_age(store, backup_path, max_age_hours, checked_at)
    steps["age"] = age_result
    if not age_result["ok"]:
        failures.append(age_result["message"])

    audit = audit_store(store)
    strict_ok = audit["errors"] == 0 and audit["warnings"] == 0
    if strict_ok:
        audit_message = "Strict audit passed: 0 errors, 0 warnings."
    else:
        audit_message = f"Strict audit failed: {audit['errors']} error(s), {audit['warnings']} warning(s)."
    steps["audit"] = {
        "ok": strict_ok,
        "errors": audit["errors"],
        "warnings": audit["warnings"],
        "issues": audit["issues"],
        "counts": audit["counts"],
        "message": audit_message,
    }
    if not strict_ok:
        failures.append(audit_message)

    try:
        restore_result = run_restore_test(store, backup_path, server_dir, node_bin, timeout_seconds)
        steps["restore"] = restore_result
    except StoreError as exc:
        restore_message = str(exc)
        steps["restore"] = {"ok": False, "message": restore_message}
        failures.append(f"Restore test failed: {restore_message}")
    except OSError as exc:
        restore_message = f"Could not run the restore test: {exc.strerror or exc}"
        steps["restore"] = {"ok": False, "message": restore_message}
        failures.append(f"Restore test failed: {restore_message}")

    result["ok"] = bool(age_result["ok"] and strict_ok and steps.get("restore", {}).get("ok"))
    return result


def print_check(result: Dict[str, Any]) -> None:
    print("TeleForge backup check")
    if result.get("backup"):
        print(f"  Backup: {result['backup']}")
        print(f"  Max age: {format_number(result.get('maxAgeHours', 0))} hours")
    else:
        print(f"  Source: {result.get('source', '')}")

    def line(ok: bool, label: str, message: str) -> None:
        print(f"  {'PASS' if ok else 'FAIL'}  {label.ljust(7)} {message}")

    steps = result.get("steps", {})
    age = steps.get("age", {})
    line(bool(age.get("ok")), "age", age.get("message", "No age result."))
    audit = steps.get("audit", {})
    line(bool(audit.get("ok")), "audit", audit.get("message", "No audit result."))
    for issue in audit.get("issues", []):
        severity = issue.get("severity", "error").upper().ljust(7)
        print(f"        {severity} {issue.get('code')} [{issue.get('count')}]: {issue.get('message')}")
        for sample in issue.get("samples", []):
            print(f"                - {sample}")
    restore = steps.get("restore", {})
    line(bool(restore.get("ok")), "restore", restore.get("message", "No restore result."))
    if result.get("ok"):
        print("PASS: backup check passed.")
    else:
        print(f"FAIL: backup check found {len(result.get('failures', []))} problem(s).")


TELEGRAM_HOSTS = {"t.me", "telegram.me", "telegram.dog"}
TELEGRAM_USERNAME_RE = re.compile(r"^[A-Za-z][A-Za-z0-9_]{3,31}$")
TELEGRAM_APP_RE = re.compile(r"^[A-Za-z0-9_]{1,64}$")
TELEGRAM_START_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
PUBLIC_HOST_RE = re.compile(r"^[a-z0-9-]+(?:\.[a-z0-9-]+)+$")
STORE_RULES: Tuple[Tuple[str, Set[str], Any], ...] = (
    (
        "Chrome Web Store",
        {"chromewebstore.google.com", "chrome.google.com"},
        re.compile(r"^/(?:webstore/detail|detail)/(?:[^/]+/)?[a-p]{32}/?$"),
    ),
    (
        "Edge Add-ons",
        {"microsoftedge.microsoft.com"},
        re.compile(r"^/addons"),
    ),
    (
        "Firefox Add-ons",
        {"addons.mozilla.org"},
        re.compile(r"/firefox/"),
    ),
)
REDIRECT_STATUSES = {301, 302, 303, 307, 308}
LINK_CHECK_USER_AGENT = "Mozilla/5.0 (compatible; TeleForgeLinkCheck/1.0)"
LINK_CHECK_BODY_BYTES = 65536
TELEGRAM_MISSING_RE = re.compile(r"<title>\s*Telegram:\s*Contact\s+@", re.I)


class FetchError(Exception):
    """One link check request could not finish. The code names the reason."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


class LinkAuditor:
    """Collect link problems. Problems with the same code and target URL are grouped."""

    def __init__(self) -> None:
        self.issues: List[Dict[str, Any]] = []
        self._seen: Dict[Tuple[str, str], Dict[str, Any]] = {}

    def add(
        self,
        code: str,
        severity: str,
        message: str,
        url: str = "",
        sample: str = "",
    ) -> None:
        key = (code, url)
        existing = self._seen.get(key)
        if existing is None:
            entry: Dict[str, Any] = {
                "code": code,
                "severity": severity,
                "message": message,
                "count": 1,
            }
            if url:
                entry["url"] = url
            if sample:
                entry["samples"] = [sample]
            self._seen[key] = entry
            self.issues.append(entry)
            return
        existing["count"] += 1
        if severity == "error":
            existing["severity"] = "error"
        if sample:
            samples = existing.setdefault("samples", [])
            if len(samples) < 5 and sample not in samples:
                samples.append(sample)

    @property
    def error_count(self) -> int:
        return sum(item["count"] for item in self.issues if item["severity"] == "error")

    @property
    def warning_count(self) -> int:
        return sum(item["count"] for item in self.issues if item["severity"] == "warning")


def safe_urlsplit(value: str) -> Any:
    try:
        parsed = urlsplit(value)
        _ = parsed.port
    except ValueError:
        return None
    return parsed


def is_public_hostname(host: str) -> bool:
    name = host.strip().lower().rstrip(".")
    if not name:
        return False
    if name == "localhost" or name.endswith((".local", ".internal", ".localhost", ".onion")):
        return False
    try:
        ipaddress.ip_address(name.strip("[]"))
    except ValueError:
        pass
    else:
        return False
    return bool(PUBLIC_HOST_RE.match(name)) and bool(re.search(r"[a-z]{2,}$", name))


def link_url_host(value: str) -> str:
    parsed = safe_urlsplit(value)
    if parsed is None:
        return ""
    return (parsed.hostname or "").strip().lower().rstrip(".")


def classify_listing_link(value: Any) -> Dict[str, Any]:
    raw = value.strip() if isinstance(value, str) else ""
    if not raw:
        return {
            "ok": False,
            "url": "",
            "code": "link.missing",
            "message": "A live listing has no link.",
        }

    def fail(code: str, message: str) -> Dict[str, Any]:
        return {"ok": False, "url": raw, "code": code, "message": message}

    parsed = safe_urlsplit(raw)
    if parsed is None or not parsed.scheme:
        return fail("link.invalid", f"The listing link is not a valid web address: {raw}")
    if parsed.scheme.lower() != "https":
        return fail("link.not_https", f"The listing link does not use HTTPS: {raw}")
    if parsed.username is not None or parsed.password is not None:
        return fail("link.credentials", f"The listing link holds a user name or password: {raw}")
    host = (parsed.hostname or "").strip().lower().rstrip(".")
    if not host or not is_public_hostname(host):
        return fail("link.unsafe_host", f"The listing link is not a public HTTPS address: {raw}")

    if host in TELEGRAM_HOSTS:
        segments = [part for part in parsed.path.split("/") if part]
        bot = segments[0] if segments else ""
        if not TELEGRAM_USERNAME_RE.match(bot):
            return fail("link.telegram_bot", f"The Telegram link does not name a bot: {raw}")
        if len(segments) > 2:
            return fail("link.telegram_path", f"The Telegram link has an unexpected path: {raw}")
        if len(segments) == 2 and not TELEGRAM_APP_RE.match(segments[1]):
            return fail("link.telegram_path", f"The Telegram Mini App link has an unexpected app name: {raw}")
        params = parse_qs(parsed.query)
        for key in ("start", "startapp"):
            for start in params.get(key, []):
                if start and not TELEGRAM_START_RE.match(start):
                    return fail("link.telegram_start", f"The Telegram start code has an unexpected form: {raw}")
        return {
            "ok": True,
            "url": raw,
            "kind": "telegram",
            "hosts": TELEGRAM_HOSTS,
            "label": "Telegram",
        }

    for label, hosts, path_re in STORE_RULES:
        if host not in hosts:
            continue
        if not path_re.search(parsed.path):
            return fail("link.store_path", f"The link does not point to a real {label} add-on page: {raw}")
        return {"ok": True, "url": raw, "kind": "store", "hosts": set(hosts), "label": label}

    return fail("link.not_allowed", f"The listing link is not an official Telegram or browser store link: {raw}")


def classify_privacy_link(value: Any) -> Dict[str, Any]:
    raw = value.strip() if isinstance(value, str) else ""
    if not raw:
        return {
            "ok": False,
            "url": "",
            "code": "privacy.missing",
            "message": "A live listing has no privacy page link.",
        }

    def fail(code: str, message: str) -> Dict[str, Any]:
        return {"ok": False, "url": raw, "code": code, "message": message}

    parsed = safe_urlsplit(raw)
    if parsed is None or not parsed.scheme:
        return fail("privacy.invalid", f"The privacy page link is not a valid web address: {raw}")
    if parsed.scheme.lower() != "https":
        return fail("privacy.not_https", f"The privacy page link does not use HTTPS: {raw}")
    if parsed.username is not None or parsed.password is not None:
        return fail("privacy.credentials", f"The privacy page link holds a user name or password: {raw}")
    host = (parsed.hostname or "").strip().lower().rstrip(".")
    if not host or not is_public_hostname(host):
        return fail("privacy.unsafe_host", f"The privacy page link is not a public HTTPS address: {raw}")
    return {"ok": True, "url": raw, "kind": "privacy", "hosts": set(), "label": "privacy page"}


def default_fetch(url: str, timeout: float) -> Dict[str, Any]:
    """Read one URL without following redirects. Private and local hosts are refused."""
    parsed = safe_urlsplit(url)
    if parsed is None or parsed.scheme.lower() != "https":
        raise FetchError("invalid_redirect", "The link is not a valid HTTPS address.")
    host = (parsed.hostname or "").strip().lower().rstrip(".")
    if not host or not is_public_hostname(host):
        raise FetchError("redirect_unsafe", "The link uses a private or local host.")
    try:
        port = parsed.port or 443
    except ValueError as exc:
        raise FetchError("invalid_redirect", "The link has an invalid port.") from exc
    try:
        addresses = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    except socket.gaierror as exc:
        raise FetchError("dns", f"Could not find {host}: {exc}") from exc
    for info in addresses:
        address = str(info[4][0]).split("%", 1)[0]
        try:
            ip = ipaddress.ip_address(address)
        except ValueError:
            continue
        if not ip.is_global:
            raise FetchError("redirect_unsafe", f"{host} points to a private or local address.")

    path = parsed.path or "/"
    if parsed.query:
        path += "?" + parsed.query
    connection: Optional[http.client.HTTPSConnection] = None
    try:
        connection = http.client.HTTPSConnection(host, port, timeout=timeout, context=ssl.create_default_context())
        connection.request(
            "GET",
            path,
            headers={
                "User-Agent": LINK_CHECK_USER_AGENT,
                "Accept": "text/html,application/xhtml+xml,*/*;q=0.8",
                "Accept-Language": "en",
            },
        )
        response = connection.getresponse()
        headers = {key.lower(): value for key, value in response.getheaders()}
        raw = response.read(LINK_CHECK_BODY_BYTES)
        return {
            "status": response.status,
            "headers": headers,
            "body": raw.decode("utf-8", "replace"),
        }
    except FetchError:
        raise
    except (TimeoutError, socket.timeout) as exc:
        raise FetchError("timeout", f"No answer within {format_number(timeout)} seconds.") from exc
    except socket.gaierror as exc:
        raise FetchError("dns", f"Could not find the host: {exc}") from exc
    except ssl.SSLError as exc:
        raise FetchError("tls", f"HTTPS certificate problem: {exc}") from exc
    except (OSError, http.client.HTTPException) as exc:
        raise FetchError("connect", f"Could not connect: {exc}") from exc
    finally:
        if connection is not None:
            connection.close()


def probe_url(
    url: str,
    timeout: float,
    max_redirects: int = 5,
    fetcher: Optional[Any] = None,
) -> Dict[str, Any]:
    """Fetch a URL and follow redirects one by one. Each redirect target must be HTTPS and public."""
    fetch = fetcher or default_fetch
    chain: List[str] = [url]
    current = url
    redirects = 0

    def failure(code: str, message: str, final_url: str, status: Optional[int] = None) -> Dict[str, Any]:
        return {
            "ok": False,
            "error": code,
            "message": message,
            "url": url,
            "finalUrl": final_url,
            "chain": list(chain),
            "status": status,
            "body": "",
        }

    while True:
        try:
            response = fetch(current, timeout)
        except FetchError as exc:
            return failure(exc.code, str(exc), current)
        except (TimeoutError, socket.timeout):
            return failure("timeout", f"No answer within {format_number(timeout)} seconds.", current)
        except Exception as exc:
            return failure("connect", f"{type(exc).__name__}: {exc}", current)
        if not isinstance(response, dict):
            return failure("connect", "The link check got an unreadable answer.", current)
        try:
            status = int(response.get("status") or 0)
        except (TypeError, ValueError):
            status = 0
        headers = response.get("headers") if isinstance(response.get("headers"), dict) else {}
        body = response.get("body") if isinstance(response.get("body"), str) else ""
        location = str(headers.get("location") or "").strip()
        if status in REDIRECT_STATUSES:
            if not location:
                return failure("status", f"answered HTTP {status} with no redirect target.", current, status)
            next_url = urljoin(current, location)
            parsed = safe_urlsplit(next_url)
            if parsed is None:
                return failure("invalid_redirect", "redirects to an invalid address.", next_url, status)
            if parsed.scheme.lower() != "https":
                return failure("redirect_not_https", f"redirects to a link that is not HTTPS: {next_url}", next_url, status)
            host = (parsed.hostname or "").strip().lower().rstrip(".")
            if not host or not is_public_hostname(host):
                return failure("redirect_unsafe", f"redirects to a private or local address: {next_url}", next_url, status)
            if next_url in chain:
                return failure("redirect_loop", f"redirects in a loop: {next_url}", next_url, status)
            if redirects >= max_redirects:
                return failure("redirect_limit", f"has more than {max_redirects} redirects.", current, status)
            redirects += 1
            chain.append(next_url)
            current = next_url
            continue
        if status < 200 or status >= 300:
            return failure("status", f"answered HTTP {status}.", current, status)
        return {
            "ok": True,
            "error": None,
            "message": "",
            "url": url,
            "finalUrl": current,
            "chain": list(chain),
            "status": status,
            "body": body,
        }


def telegram_page_missing(body: str) -> bool:
    """A t.me page for a missing account has the Contact title and no account details block."""
    if not body or "tgme_page_extra" in body:
        return False
    return bool(TELEGRAM_MISSING_RE.search(body))


def record_probe_issues(
    auditor: LinkAuditor,
    record: Dict[str, str],
    field: str,
    spec: Dict[str, Any],
    probe: Dict[str, Any],
    timeout: float,
    max_redirects: int,
) -> None:
    prefix = "link" if field == "link" else "privacy"
    url = spec["url"]
    sample = record["label"]
    if not probe.get("ok"):
        error = probe.get("error") or "connect"
        final = probe.get("finalUrl") or url
        status = probe.get("status")
        detail = probe.get("message") or ""
        if error == "timeout":
            message = f"{url} did not answer within {format_number(timeout)} seconds."
        elif error == "dns":
            message = f"{url} uses a host name that cannot be found."
        elif error == "tls":
            message = f"{url} has an HTTPS certificate problem."
        elif error == "redirect_loop":
            message = f"{url} redirects in a loop: {final}"
        elif error == "redirect_limit":
            message = f"{url} has more than {max_redirects} redirects."
        elif error == "redirect_not_https":
            message = f"{url} redirects to a link that is not HTTPS: {final}"
        elif error == "redirect_unsafe":
            message = f"{url} redirects to a private or local address: {final}"
        elif error == "invalid_redirect":
            message = f"{url} redirects to an invalid address."
        elif error == "status":
            if final != url:
                message = f"{url} redirects to {final}, which answered HTTP {status}."
            else:
                message = f"{url} answered HTTP {status}."
        else:
            message = f"Could not check {url}: {detail or 'connection failed.'}"
        auditor.add(f"{prefix}.{error}", "error", message, url=url, sample=sample)
        return

    chain = probe.get("chain") or [url]
    final = probe.get("finalUrl") or url
    if field == "link":
        allowed = spec.get("hosts") or set()
        offsite = [hop for hop in chain if link_url_host(hop) not in allowed]
        if offsite:
            if spec.get("kind") == "telegram":
                message = f"{url} redirects to {final}, which is not an official Telegram link."
            else:
                message = f"{url} redirects to {final}, which is not an official {spec.get('label', 'store')} page."
            auditor.add("link.redirect_offsite", "error", message, url=url, sample=sample)
            return
        if len(chain) > 1:
            auditor.add("link.redirect", "warning", f"{url} redirects to {final}.", url=url, sample=sample)
        if spec.get("kind") == "telegram" and telegram_page_missing(probe.get("body") or ""):
            auditor.add(
                "link.telegram_missing",
                "error",
                f"Telegram shows no account at {url}.",
                url=url,
                sample=sample,
            )
        return

    if len(chain) > 1:
        message = f"Privacy page {url} redirects to {final}."
        if link_url_host(final) != link_url_host(url):
            message += " The page is on another site."
        auditor.add("privacy.redirect", "warning", message, url=url, sample=sample)


def check_links(
    store: StoreData,
    timeout: float = 10.0,
    max_redirects: int = 5,
    workers: int = 8,
    fetcher: Optional[Any] = None,
    now: Optional[float] = None,
) -> Dict[str, Any]:
    """Check every live listing link and privacy page. The store data is never changed."""
    auditor = LinkAuditor()
    records: List[Dict[str, Any]] = []
    urls: List[str] = []
    seen_urls: Set[str] = set()

    for index, pub in enumerate(as_list(store.db, "published")):
        if not is_object(pub):
            continue
        pub_id = text(pub.get("id"))
        ref = text(pub.get("ref"))
        name = text(pub.get("name"))
        label = f"{pub_id or ref or f'listing {index + 1}'} ({name})" if name else (pub_id or ref or f"listing {index + 1}")
        link_spec = classify_listing_link(pub.get("link"))
        privacy_spec = classify_privacy_link(pub.get("privacy"))
        for spec in (link_spec, privacy_spec):
            if not spec.get("ok"):
                auditor.add(spec["code"], "error", spec["message"], url=spec.get("url", ""), sample=label)
            else:
                url = spec["url"]
                if url not in seen_urls:
                    seen_urls.add(url)
                    urls.append(url)
        records.append(
            {
                "label": label,
                "link": link_spec,
                "privacy": privacy_spec,
            }
        )

    probes: Dict[str, Dict[str, Any]] = {}
    if urls:
        def run_one(target: str) -> Tuple[str, Dict[str, Any]]:
            return target, probe_url(target, timeout, max_redirects, fetcher=fetcher)

        if workers <= 1 or len(urls) == 1:
            results = [run_one(target) for target in urls]
        else:
            with concurrent.futures.ThreadPoolExecutor(max_workers=min(workers, len(urls))) as pool:
                results = list(pool.map(run_one, urls))
        for target, result in results:
            probes[target] = result

    for record in records:
        for field in ("link", "privacy"):
            spec = record[field]
            if spec.get("ok"):
                record_probe_issues(
                    auditor,
                    record,
                    field,
                    spec,
                    probes[spec["url"]],
                    timeout,
                    max_redirects,
                )

    checked_at = time.time() if now is None else now
    return {
        "ok": auditor.error_count == 0,
        "source": store.source,
        "sourceType": store.source_type,
        "checkedAt": iso_utc(checked_at),
        "timeoutSeconds": timeout,
        "maxRedirects": max_redirects,
        "counts": {
            "listings": len(records),
            "links": sum(1 for record in records if record["link"].get("ok")),
            "privacyPages": sum(1 for record in records if record["privacy"].get("ok")),
            "urls": len(urls),
        },
        "errors": auditor.error_count,
        "warnings": auditor.warning_count,
        "issues": auditor.issues,
    }


def print_check_links(result: Dict[str, Any]) -> None:
    counts = result.get("counts") or {}
    print("TeleForge live link check")
    print(f"  Source: {result.get('source', '')}")
    print(
        "  Live listings: {listings} | Links checked: {links} | Privacy pages checked: {privacyPages} | Unique URLs: {urls}".format(
            listings=counts.get("listings", 0),
            links=counts.get("links", 0),
            privacyPages=counts.get("privacyPages", 0),
            urls=counts.get("urls", 0),
        )
    )
    for issue in result.get("issues", []):
        severity = issue.get("severity", "error").upper().ljust(7)
        print(f"  {severity} {issue.get('code')} [{issue.get('count')}]: {issue.get('message')}")
        for sample in issue.get("samples", []):
            print(f"          - {sample}")
    if result.get("errors"):
        print(f"FAIL: {result['errors']} error(s), {result.get('warnings', 0)} warning(s).")
    elif result.get("warnings"):
        print(f"PASS with {result['warnings']} warning(s).")
    else:
        print("PASS: no broken links found.")


def positive_int(value: str) -> int:
    try:
        number = int(value)
    except ValueError as exc:
        raise argparse.ArgumentTypeError(f"{value!r} is not a whole number.") from exc
    if number <= 0:
        raise argparse.ArgumentTypeError("Use a whole number greater than 0.")
    return number


def positive_number(value: str) -> float:
    try:
        number = float(value)
    except ValueError as exc:
        raise argparse.ArgumentTypeError(f"{value!r} is not a number.") from exc
    if not math.isfinite(number) or number <= 0:
        raise argparse.ArgumentTypeError("Use a number greater than 0.")
    return number


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="teleforge_store.py",
        description="Audit, compare, redact, export, and test TeleForge store backups (stdlib only).",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    audit = sub.add_parser("audit", help="Check a backup for damaged data, broken links, and security problems.")
    audit.add_argument("source", help="Backup .tar, database .json, or data directory.")
    audit.add_argument("--json", action="store_true", help="Print the report as JSON.")
    audit.add_argument("--strict", action="store_true", help="Exit with code 1 when warnings are found.")

    diff = sub.add_parser("diff", help="Compare two backups: accounts, listings, submissions, and media.")
    diff.add_argument("old", help="Older backup (.tar, .json, or data directory).")
    diff.add_argument("new", help="Newer backup (.tar, .json, or data directory).")
    diff.add_argument("--json", action="store_true", help="Print the comparison as JSON.")

    export = sub.add_parser("export", aliases=["export-listings"], help="Export live listings and their statistics.")
    export.add_argument("source", help="Backup .tar, database .json, or data directory.")
    export.add_argument("--format", choices=("csv", "json"), default="csv", help="Output format (default: csv).")
    export.add_argument("--out", default="-", help="Output file path, or - for stdout (default).")
    export.add_argument("--include-emails", action="store_true", help="Include builder email addresses in the export.")

    redact = sub.add_parser("redact", help="Write a safe copy of a backup for support and debugging.")
    redact.add_argument("source", help="Backup .tar, database .json, or data directory.")
    redact.add_argument("--out", required=True, help="Output file path ending in .tar or .json.")
    redact.add_argument("--json", action="store_true", help="Print the summary as JSON.")

    check = sub.add_parser(
        "check",
        help="Check the newest backup: age, strict audit, and a real restore test on a temporary server.",
    )
    check.add_argument(
        "source",
        nargs="?",
        default=".",
        help="Backup file, or folder that holds backup files. A folder uses its newest .tar or .json file (default: .).",
    )
    check.add_argument("--max-age-hours", type=positive_number, default=24.0, help="Oldest allowed backup age in hours (default: 24).")
    check.add_argument("--json", action="store_true", help="Print the report as JSON.")
    check.add_argument("--server-dir", default=None, help="TeleForge folder that holds server.js (default: this tool's parent folder).")
    check.add_argument("--node", default=None, help="Node.js program to run the temporary server (default: NODE or node).")
    check.add_argument("--timeout", type=positive_number, default=60.0, help="Restore request timeout in seconds (default: 60).")

    check_links_parser = sub.add_parser(
        "check-links",
        help="Test live listing links and privacy pages for problems without changing the store.",
    )
    check_links_parser.add_argument("source", help="Backup .tar, database .json, or data directory that holds live listings.")
    check_links_parser.add_argument("--timeout", type=positive_number, default=10.0, help="Wait for each link in seconds (default: 10).")
    check_links_parser.add_argument("--max-redirects", type=positive_int, default=5, help="Most redirects to follow per link (default: 5).")
    check_links_parser.add_argument("--workers", type=positive_int, default=8, help="Links to check at the same time (default: 8).")
    check_links_parser.add_argument("--json", action="store_true", help="Print the report as JSON.")
    return parser


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        if args.command == "audit":
            store = load_source(args.source)
            result = audit_store(store)
            if args.json:
                print(json.dumps(result, indent=2, ensure_ascii=False))
            else:
                print_audit(result)
            if result["errors"]:
                return 1
            if args.strict and result["warnings"]:
                return 1
            return 0
        if args.command == "diff":
            old = load_source(args.old)
            new = load_source(args.new)
            result = diff_stores(old, new)
            if args.json:
                print(json.dumps(result, indent=2, ensure_ascii=False))
            else:
                print_diff(result)
            return 0
        if args.command in ("export", "export-listings"):
            store = load_source(args.source)
            result = export_listings(store, args.format, args.out, args.include_emails)
            output = result.pop("output")
            if args.out == "-":
                sys.stdout.write(output)
            else:
                print(json.dumps(result, ensure_ascii=False))
            return 0
        if args.command == "redact":
            result = redact_backup(args.source, args.out)
            if args.json:
                print(json.dumps(result, indent=2, ensure_ascii=False))
            else:
                print_redact(result)
            return 0
        if args.command == "check":
            result = run_check(
                args.source,
                max_age_hours=args.max_age_hours,
                server_dir=args.server_dir,
                node_bin=args.node,
                timeout_seconds=args.timeout,
            )
            if args.json:
                print(json.dumps(result, indent=2, ensure_ascii=False))
            else:
                print_check(result)
            return 0 if result["ok"] else 1
        if args.command == "check-links":
            store = load_source(args.source)
            result = check_links(
                store,
                timeout=args.timeout,
                max_redirects=args.max_redirects,
                workers=args.workers,
            )
            if args.json:
                print(json.dumps(result, indent=2, ensure_ascii=False))
            else:
                print_check_links(result)
            return 0 if result["ok"] else 1
    except StoreError as exc:
        if getattr(args, "json", False):
            print(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False))
        else:
            print(f"Error: {exc}", file=sys.stderr)
        return 2
    return 2


if __name__ == "__main__":
    sys.exit(main())
