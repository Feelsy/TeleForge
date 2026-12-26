"""Tests for tools/teleforge_store.py. Run with: python3 -m unittest discover -s tests -p "test_*.py"."""

import csv
import importlib.util
import io
import json
import os
import re
import subprocess
import sys
import tarfile
import tempfile
import threading
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TOOL = ROOT / "tools" / "teleforge_store.py"
PNG = bytes.fromhex(
    "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489"
    "0000000d4944415478da63f8cfc0f01f00050001ff89993d1d0000000049454e44ae426082"
)
MEDIA_A = "11111111-2222-3333-4444-555555555555.png"
MEDIA_B = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.png"
EMAIL_RE = re.compile(r"[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+")


def all_strings(value):
    if isinstance(value, dict):
        for key, item in value.items():
            if isinstance(key, str):
                yield key
            yield from all_strings(item)
    elif isinstance(value, list):
        for item in value:
            yield from all_strings(item)
    elif isinstance(value, str):
        yield value


def user(uid, email, name, role="user", **extra):
    row = {
        "id": uid,
        "name": name,
        "email": email,
        "salt": "a" * 32,
        "hash": "b" * 128,
        "role": role,
        "emailVerifiedAt": "2026-12-01T00:00:00.000Z",
        "createdAt": "2026-12-01T00:00:00.000Z",
    }
    row.update(extra)
    return row


def base_db():
    return {
        "users": [
            user("usr_admin", "reviewer@example.test", "Reviewer", "admin"),
            user("usr_maker", "maker@example.test", "Maker"),
        ],
        "sessions": [
            {"id": "ses_1", "userId": "usr_admin", "tokenHash": "c" * 64, "expiresAt": 4102444800000}
        ],
        "saved": [{"userId": "usr_maker", "extId": "c-ts-abc123", "addedAt": 1764547200000}],
        "media": [
            {"filename": MEDIA_A, "userId": "usr_maker", "size": len(PNG), "mimeType": "image/png", "kind": "image", "createdAt": "2026-12-01T00:00:00.000Z"}
        ],
        "sync": [],
        "submissions": [
            {
                "ref": "TS-ABC123",
                "userId": "usr_maker",
                "builderName": "Maker",
                "builderEmail": "maker@example.test",
                "name": "Relay",
                "category": "productivity",
                "pitch": "Relay messages between chats.",
                "link": "https://t.me/relay_bot",
                "privacy": "https://example.test/privacy",
                "worksIn": ["Chats"],
                "notes": "",
                "media": [{"url": f"/api/media/{MEDIA_A}", "type": "image", "mimeType": "image/png", "size": len(PNG)}],
                "scan": {"status": "passed", "riskScore": 12},
                "status": "approved",
                "reviewNote": "",
                "createdAt": "2026-12-02T00:00:00.000Z",
                "updatedAt": None,
                "reviewedAt": "2026-12-03T00:00:00.000Z",
                "reviewedBy": "reviewer@example.test",
            },
            {
                "ref": "TS-DEF456",
                "userId": "usr_maker",
                "builderName": "Maker",
                "builderEmail": "maker@example.test",
                "name": "Later",
                "category": "ai",
                "pitch": "A listing that is still waiting.",
                "link": "https://t.me/later_bot",
                "privacy": "https://example.test/privacy-later",
                "worksIn": ["Groups"],
                "notes": "",
                "media": [],
                "scan": {"status": "warning", "riskScore": 30},
                "status": "pending",
                "reviewNote": "",
                "createdAt": "2026-12-04T00:00:00.000Z",
                "updatedAt": None,
                "reviewedAt": None,
                "reviewedBy": None,
            },
        ],
        "published": [
            {
                "id": "c-ts-abc123",
                "ref": "TS-ABC123",
                "name": "Relay",
                "category": "productivity",
                "pitch": "Relay messages between chats.",
                "link": "https://t.me/relay_bot",
                "privacy": "https://example.test/privacy",
                "worksIn": ["Chats"],
                "media": [{"url": f"/api/media/{MEDIA_A}", "type": "image", "mimeType": "image/png", "size": len(PNG)}],
                "publishedAt": "2026-12-03T00:00:00.000Z",
            }
        ],
        "takenDown": [],
        "showcaseRequests": [],
        "reviewerNotices": [],
        "telegramLinks": [],
        "telegramConnected": [
            {"userId": "usr_maker", "tgId": "1001", "extId": "c-ts-abc123", "connectedAt": "2026-12-04T00:00:00.000Z", "source": "bot"}
        ],
        "telegramTickets": [],
        "telegramUpdates": [],
        "activity": [],
        "passwordResets": [],
        "emailVerifications": [],
        "reviewerInvites": [],
        "issueReports": [
            {"id": "iss_1", "ref": "BUG-TEST01", "userId": "usr_maker", "category": "other", "whatHappened": "A test report.", "createdAt": "2026-12-04T00:00:00.000Z"}
        ],
        "notifications": [
            {"id": "ntf_1", "userId": "usr_maker", "title": "Approved", "body": "Relay is live.", "createdAt": "2026-12-03T00:00:00.000Z"}
        ],
        "stats": {
            "c-ts-abc123": {
                "total": {"views": 41, "adds": 7, "connects": 3},
                "daily": {"2026-12-04": {"views": 4, "adds": 1}},
            }
        },
        "compat": {"clients": {}, "checks": {}, "requests": {}},
        "statusHistory": {},
        "engine": {},
        "adminLog": [],
        "signingKey": "d" * 64,
    }


def make_tar(path, db, media=None, mtime=None):
    media = media if media is not None else {MEDIA_A: PNG}
    stamp = int(time.time() if mtime is None else mtime)
    with tarfile.open(path, "w", format=tarfile.USTAR_FORMAT) as archive:
        raw = json.dumps(db).encode("utf-8")
        info = tarfile.TarInfo("db.json")
        info.size = len(raw)
        info.mtime = stamp
        archive.addfile(info, io.BytesIO(raw))
        for name, data in media.items():
            info = tarfile.TarInfo(f"media/{name}")
            info.size = len(data)
            info.mtime = stamp
            archive.addfile(info, io.BytesIO(data))


def make_dir(path, db, media=None):
    path.mkdir(parents=True, exist_ok=True)
    (path / "db.json").write_text(json.dumps(db), encoding="utf-8")
    if media is not None:
        media_dir = path / "media"
        media_dir.mkdir()
        for name, data in media.items():
            (media_dir / name).write_bytes(data)


def rich_db():
    db = base_db()
    db["users"][1]["createdBy"] = "reviewer@example.test"
    db["submissions"][0]["reviewedBy"] = "reviewer@example.test"
    db["telegramLinks"] = [
        {"userId": "usr_maker", "tgId": "777000", "username": "maker_tg", "name": "Maker TG", "linkedAt": "2026-12-04T00:00:00.000Z"}
    ]
    db["telegramConnected"][0]["tgId"] = "1001"
    db["telegramTickets"] = [
        {"ticket": "A1B2C3D4E5F6", "userId": "usr_maker", "createdAt": 1764547200000, "expiresAt": 4102444800000}
    ]
    db["reviewerLogins"] = [
        {
            "id": "rlg_1",
            "userId": "usr_admin",
            "challengeHash": "4" * 64,
            "codeSalt": "e" * 32,
            "codeHash": "f" * 64,
            "createdAt": "2026-12-04T00:00:00.000Z",
            "expiresAt": 4102444800000,
            "attempts": 0,
        }
    ]
    db["passwordResets"] = [
        {"tokenHash": "1" * 64, "userId": "usr_maker", "createdAt": "2026-12-04T00:00:00.000Z", "expiresAt": 4102444800000}
    ]
    db["emailVerifications"] = [
        {"tokenHash": "2" * 64, "userId": "usr_maker", "email": "maker@example.test", "createdAt": "2026-12-04T00:00:00.000Z", "expiresAt": 4102444800000}
    ]
    db["reviewerInvites"] = [
        {
            "id": "inv_1",
            "email": "invitee@example.test",
            "name": "Invitee",
            "tokenHash": "3" * 64,
            "invitedBy": "reviewer@example.test",
            "createdAt": "2026-12-04T00:00:00.000Z",
            "expiresAt": 4102444800000,
        }
    ]
    db["issueReports"][0]["email"] = "maker@example.test"
    db["notifications"].append(
        {
            "id": "ntf_2",
            "userId": "usr_maker",
            "title": "Contact",
            "body": "Email maker@example.test for help.",
            "createdAt": "2026-12-03T00:00:00.000Z",
            "readAt": None,
        }
    )
    db["adminLog"] = [
        {
            "id": "log_1",
            "at": "2026-12-04T00:00:00.000Z",
            "by": "reviewer@example.test",
            "action": "user-create",
            "text": "Created account for maker@example.test",
        }
    ]
    db["compat"]["checks"]["c-ts-abc123"] = {
        "checkedAt": "2026-12-04T00:00:00.000Z",
        "checkedBy": "reviewer@example.test",
        "clients": {},
        "note": "",
    }
    return db


def load_tool_module():
    spec = importlib.util.spec_from_file_location("teleforge_store_under_test", TOOL)
    module = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


def live_listing(pid, link, privacy, name=None, ref=None):
    return {
        "id": pid,
        "ref": ref or f"TS-{pid[-6:].upper()}",
        "name": name or f"Listing {pid}",
        "category": "productivity",
        "pitch": "A short pitch.",
        "link": link,
        "privacy": privacy,
        "worksIn": ["Chats"],
        "media": [],
        "publishedAt": "2026-12-03T00:00:00.000Z",
    }


def page(status=200, body="<title>OK</title>", headers=None):
    return {"status": status, "headers": headers or {}, "body": body}


def redirect(location, status=302):
    return {"status": status, "headers": {"location": location}, "body": ""}


TELEGRAM_LIVE_BODY = (
    '<title>Telegram: Launch @relay_bot</title>'
    '<div class="tgme_page_extra">@relay_bot</div>'
)
TELEGRAM_MISSING_BODY = (
    '<title>Telegram: Contact @dead_bot</title>'
    '<div class="tgme_page_description">If you have Telegram, you can contact @dead_bot right away.</div>'
)


class FakeFetcher:
    def __init__(self, routes):
        self.routes = routes
        self.calls = []
        self.lock = threading.Lock()

    def __call__(self, url, timeout):
        with self.lock:
            self.calls.append(url)
        action = self.routes.get(url)
        if action is None:
            raise AssertionError(f"Unexpected network call: {url}")
        if isinstance(action, Exception):
            raise action
        return action


class StoreToolsTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.dir = Path(self.temp.name)

    def run_tool(self, *args):
        return subprocess.run(
            [sys.executable, str(TOOL), *map(str, args)],
            capture_output=True,
            text=True,
            encoding="utf-8",
        )

    def test_audit_valid_tar_backup(self):
        archive = self.dir / "teleforge-backup.tar"
        make_tar(archive, base_db())
        result = self.run_tool("audit", archive, "--json")
        self.assertEqual(result.returncode, 0, result.stderr + result.stdout)
        report = json.loads(result.stdout)
        self.assertTrue(report["ok"])
        self.assertEqual(report["errors"], 0)
        self.assertEqual(report["warnings"], 0, report["issues"])
        self.assertEqual(report["counts"]["users"], 2)
        self.assertEqual(report["counts"]["live"], 1)
        self.assertEqual(report["counts"]["submissions"], 2)
        self.assertEqual(report["counts"]["media"], 1)

    def test_audit_detects_broken_references_and_secrets(self):
        db = base_db()
        db["saved"].append({"userId": "usr_ghost", "extId": "c-ts-abc123", "addedAt": 1})
        db["users"].append(user("usr_dup", "MAKER@example.test", "Copy"))
        db["users"][1]["password"] = "plain-text"
        db["published"][0]["media"] = [
            {"url": "/api/media/99999999-9999-9999-9999-999999999999.png", "type": "image", "mimeType": "image/png", "size": 10}
        ]
        archive = self.dir / "broken.tar"
        make_tar(archive, db, media={})
        result = self.run_tool("audit", archive, "--json")
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        report = json.loads(result.stdout)
        self.assertFalse(report["ok"])
        codes = {issue["code"] for issue in report["issues"]}
        self.assertIn("saved.user", codes)
        self.assertIn("users.duplicate_email", codes)
        self.assertIn("users.plaintext", codes)
        self.assertIn("media.record_missing_file", codes)
        self.assertIn("media.reference_missing", codes)
        human = self.run_tool("audit", archive)
        self.assertEqual(human.returncode, 1)
        self.assertIn("FAIL:", human.stdout)

    def test_audit_warning_and_strict_mode(self):
        db = base_db()
        db["stats"]["c-ts-gone"] = {"total": {"views": 1, "adds": 0, "connects": 0}, "daily": {}}
        data_dir = self.dir / "data"
        make_dir(data_dir, db, media=None)
        normal = self.run_tool("audit", data_dir, "--json")
        self.assertEqual(normal.returncode, 0, normal.stdout + normal.stderr)
        report = json.loads(normal.stdout)
        self.assertTrue(report["ok"])
        self.assertEqual(report["warnings"], 1)
        self.assertEqual(report["issues"][0]["code"], "stats.orphan")
        strict = self.run_tool("audit", data_dir, "--strict")
        self.assertEqual(strict.returncode, 1)
        self.assertIn("PASS with 1 warning", strict.stdout)

    def test_audit_rejects_unsafe_archive_entries(self):
        archive = self.dir / "unsafe.tar"
        db = base_db()
        make_tar(archive, db)
        with tarfile.open(archive, "a") as tar:
            info = tarfile.TarInfo("../escape.txt")
            info.size = 4
            tar.addfile(info, io.BytesIO(b"nope"))
        result = self.run_tool("audit", archive, "--json")
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        report = json.loads(result.stdout)
        self.assertIn("archive.unexpected_entry", {issue["code"] for issue in report["issues"]})

    def test_invalid_sources_exit_with_code_two(self):
        bad = self.dir / "bad.json"
        bad.write_text("{not json", encoding="utf-8")
        result = self.run_tool("audit", bad)
        self.assertEqual(result.returncode, 2)
        self.assertIn("Error:", result.stderr)
        settings = self.dir / "settings.json"
        settings.write_text(json.dumps({"format": "telestore-backup", "formatVersion": 1}), encoding="utf-8")
        result = self.run_tool("audit", settings, "--json")
        self.assertEqual(result.returncode, 2)
        self.assertIn("Backup & sync settings file", json.loads(result.stdout)["error"])
        result = self.run_tool("audit", self.dir / "missing.json")
        self.assertEqual(result.returncode, 2)

    def test_json_backup_audit_does_not_require_media(self):
        db = base_db()
        backup = self.dir / "teleforge-backup.json"
        backup.write_text(json.dumps(db), encoding="utf-8")
        result = self.run_tool("audit", backup, "--json")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        report = json.loads(result.stdout)
        self.assertEqual(report["sourceType"], "json")
        self.assertEqual(report["errors"], 0, report["issues"])

    def test_diff_reports_account_listing_submission_and_media_changes(self):
        old = self.dir / "old.tar"
        new = self.dir / "new.tar"
        make_tar(old, base_db())
        db = base_db()
        db["users"].append(user("usr_new", "new@example.test", "New Maker"))
        db["published"][0]["pitch"] = "Relay messages between groups."
        db["published"][0]["media"].append(
            {"url": f"/api/media/{MEDIA_B}", "type": "image", "mimeType": "image/png", "size": len(PNG)}
        )
        db["submissions"][1]["status"] = "approved"
        db["media"].append(
            {"filename": MEDIA_B, "userId": "usr_maker", "size": len(PNG), "mimeType": "image/png", "kind": "image", "createdAt": "2026-12-05T00:00:00.000Z"}
        )
        make_tar(new, db, media={MEDIA_A: PNG, MEDIA_B: PNG})
        result = self.run_tool("diff", old, new, "--json")
        self.assertEqual(result.returncode, 0, result.stderr)
        report = json.loads(result.stdout)
        self.assertEqual(report["counts"]["users"], {"before": 2, "after": 3, "delta": 1})
        self.assertEqual(report["counts"]["published"]["delta"], 0)
        self.assertEqual([row["id"] for row in report["users"]["added"]], ["usr_new"])
        changed = report["listings"]["changed"][0]
        self.assertEqual(changed["id"], "c-ts-abc123")
        self.assertIn("pitch", changed["fields"])
        self.assertIn("media", changed["fields"])
        self.assertEqual(report["submissions"]["statusChanged"][0]["to"], "approved")
        self.assertEqual(report["media"]["added"], [MEDIA_B])
        human = self.run_tool("diff", old, new)
        self.assertEqual(human.returncode, 0)
        self.assertIn("+1", human.stdout)
        self.assertIn("added: id=usr_new", human.stdout)
        self.assertIn("pitch", human.stdout)

    def test_export_csv_and_json(self):
        archive = self.dir / "backup.tar"
        make_tar(archive, base_db())
        result = self.run_tool("export", archive, "--format", "csv")
        self.assertEqual(result.returncode, 0, result.stderr)
        rows = list(csv.DictReader(io.StringIO(result.stdout)))
        self.assertEqual(len(rows), 1)
        row = rows[0]
        self.assertEqual(row["id"], "c-ts-abc123")
        self.assertEqual(row["name"], "Relay")
        self.assertEqual(row["owner"], "Maker")
        self.assertEqual(row["views"], "41")
        self.assertEqual(row["adds"], "7")
        self.assertEqual(row["connects"], "3")
        self.assertEqual(row["saved"], "1")
        self.assertEqual(row["connected"], "1")
        self.assertEqual(row["media"], "1")
        self.assertEqual(row["scanStatus"], "passed")
        self.assertEqual(row["scanRisk"], "12")
        self.assertNotIn("ownerEmail", row)

        result = self.run_tool("export", archive, "--format", "json", "--include-emails")
        self.assertEqual(result.returncode, 0, result.stderr)
        payload = json.loads(result.stdout)
        self.assertEqual(payload["format"], "teleforge-listings")
        self.assertEqual(payload["listings"][0]["ownerEmail"], "maker@example.test")

        out_file = self.dir / "listings.json"
        result = self.run_tool("export-listings", archive, "--format", "json", "--out", out_file)
        self.assertEqual(result.returncode, 0, result.stderr)
        summary = json.loads(result.stdout)
        self.assertEqual(summary["listings"], 1)
        self.assertNotIn("ownerEmail", json.loads(out_file.read_text(encoding="utf-8"))["listings"][0])

        csv_file = self.dir / "listings.csv"
        result = self.run_tool("export", archive, "--out", csv_file)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout)["format"], "csv")
        self.assertIn("Relay", csv_file.read_text(encoding="utf-8"))

    def test_redact_tar_writes_safe_copy_and_keeps_structure(self):
        archive = self.dir / "source.tar"
        db = rich_db()
        make_tar(archive, db)
        original = archive.read_bytes()
        safe = self.dir / "safe.tar"
        result = self.run_tool("redact", archive, "--out", safe, "--json")
        self.assertEqual(result.returncode, 0, result.stderr + result.stdout)
        summary = json.loads(result.stdout)
        self.assertTrue(summary["ok"])
        self.assertEqual(summary["format"], "tar")
        self.assertEqual(summary["mediaFiles"], 1)
        self.assertEqual(Path(summary["out"]), safe)
        redacted_counts = summary["redacted"]
        self.assertEqual(redacted_counts["accounts"], 2)
        self.assertEqual(redacted_counts["sessions"], 1)
        self.assertEqual(redacted_counts["passwordResets"], 1)
        self.assertEqual(redacted_counts["emailVerifications"], 1)
        self.assertEqual(redacted_counts["reviewerInvites"], 1)
        self.assertEqual(redacted_counts["telegramLinks"], 1)
        self.assertEqual(redacted_counts["telegramConnections"], 1)
        self.assertEqual(redacted_counts["telegramTickets"], 1)
        self.assertEqual(redacted_counts["reviewerLogins"], 1)
        self.assertEqual(redacted_counts["signingKey"], 1)
        self.assertGreaterEqual(redacted_counts["emails"], 10)
        self.assertEqual(archive.read_bytes(), original)

        with tarfile.open(safe, "r:*") as output:
            self.assertEqual(sorted(output.getnames()), ["db.json", f"media/{MEDIA_A}"])
            db_raw = output.extractfile("db.json").read().decode("utf-8")
            media_raw = output.extractfile(f"media/{MEDIA_A}").read()
        self.assertEqual(media_raw, PNG)
        redacted = json.loads(db_raw)

        self.assertEqual(set(redacted.keys()), set(db.keys()))
        for key in (
            "users",
            "sessions",
            "saved",
            "media",
            "submissions",
            "published",
            "telegramLinks",
            "telegramConnected",
            "telegramTickets",
            "reviewerLogins",
            "passwordResets",
            "emailVerifications",
            "reviewerInvites",
            "issueReports",
            "notifications",
            "adminLog",
        ):
            self.assertEqual(len(redacted[key]), len(db[key]), key)
        self.assertEqual(set(redacted["users"][0].keys()), set(db["users"][0].keys()))
        self.assertEqual(set(redacted["sessions"][0].keys()), set(db["sessions"][0].keys()))
        self.assertEqual(redacted["users"][0]["salt"], "[redacted password hash]")
        self.assertEqual(redacted["users"][0]["hash"], "[redacted password hash]")
        self.assertEqual(redacted["users"][0]["role"], "admin")
        self.assertEqual(redacted["users"][0]["email"], "[redacted email]")
        self.assertEqual(redacted["sessions"][0]["tokenHash"], "[redacted session hash]")
        self.assertEqual(redacted["sessions"][0]["userId"], "usr_admin")
        self.assertEqual(redacted["passwordResets"][0]["tokenHash"], "[redacted code]")
        self.assertEqual(redacted["emailVerifications"][0]["tokenHash"], "[redacted code]")
        self.assertEqual(redacted["reviewerInvites"][0]["tokenHash"], "[redacted code]")
        self.assertEqual(redacted["telegramLinks"][0]["tgId"], "[redacted telegram]")
        self.assertEqual(redacted["telegramLinks"][0]["username"], "[redacted telegram]")
        self.assertEqual(redacted["telegramLinks"][0]["name"], "[redacted telegram]")
        self.assertEqual(redacted["telegramLinks"][0]["userId"], "usr_maker")
        self.assertEqual(redacted["telegramConnected"][0]["tgId"], "[redacted telegram]")
        self.assertEqual(redacted["telegramConnected"][0]["extId"], "c-ts-abc123")
        self.assertEqual(redacted["telegramTickets"][0]["ticket"], "[redacted code]")
        self.assertEqual(redacted["reviewerLogins"][0]["challengeHash"], "[redacted code]")
        self.assertEqual(redacted["reviewerLogins"][0]["codeHash"], "[redacted code]")
        self.assertEqual(redacted["reviewerLogins"][0]["userId"], "usr_admin")
        self.assertEqual(redacted["signingKey"], "[redacted signing key]")
        self.assertEqual(redacted["adminLog"][0]["by"], "[redacted email]")
        self.assertIn("[redacted email]", redacted["adminLog"][0]["text"])
        self.assertIn("Email [redacted email] for help.", redacted["notifications"][1]["body"])
        self.assertEqual(redacted["issueReports"][0]["email"], "[redacted email]")
        self.assertEqual(redacted["published"][0]["name"], "Relay")
        self.assertEqual(redacted["published"][0]["privacy"], "https://example.test/privacy")
        self.assertEqual(redacted["stats"]["c-ts-abc123"]["total"]["views"], 41)

        lower_raw = db_raw.lower()
        for secret in (
            "reviewer@example.test",
            "maker@example.test",
            "invitee@example.test",
            "a" * 32,
            "b" * 128,
            "c" * 64,
            "d" * 64,
            "1" * 64,
            "2" * 64,
            "3" * 64,
            "4" * 64,
            "f" * 64,
            "777000",
            "1001",
            "maker_tg",
            "Maker TG".lower(),
            "A1B2C3D4E5F6".lower(),
        ):
            self.assertNotIn(secret, lower_raw)
        for value in all_strings(redacted):
            self.assertIsNone(EMAIL_RE.search(value), value)

        audit = self.run_tool("audit", safe, "--json")
        report = json.loads(audit.stdout)
        codes = {issue["code"] for issue in report["issues"]}
        self.assertFalse(any(code.startswith("archive.") for code in codes), codes)
        self.assertEqual(report["counts"]["users"], 2)
        self.assertEqual(report["counts"]["live"], 1)
        self.assertEqual(report["counts"]["submissions"], 2)
        self.assertEqual(report["counts"]["media"], 1)

        human = self.run_tool("redact", archive, "--out", self.dir / "safe-human.tar")
        self.assertEqual(human.returncode, 0, human.stderr + human.stdout)
        self.assertIn("Redacted copy written:", human.stdout)
        self.assertIn("Media files copied unchanged: 1", human.stdout)
        self.assertIn("email addresses:", human.stdout)

    def test_redact_json_and_directory_sources(self):
        db = rich_db()
        source_json = self.dir / "source.json"
        source_json.write_text(json.dumps(db), encoding="utf-8")
        original_json = source_json.read_text(encoding="utf-8")
        safe_json = self.dir / "safe.json"
        result = self.run_tool("redact", source_json, "--out", safe_json, "--json")
        self.assertEqual(result.returncode, 0, result.stderr + result.stdout)
        summary = json.loads(result.stdout)
        self.assertEqual(summary["format"], "json")
        self.assertEqual(summary["mediaFiles"], 0)
        self.assertEqual(source_json.read_text(encoding="utf-8"), original_json)
        redacted = json.loads(safe_json.read_text(encoding="utf-8"))
        self.assertEqual(len(redacted["users"]), 2)
        self.assertEqual(redacted["users"][0]["email"], "[redacted email]")
        self.assertEqual(redacted["users"][0]["hash"], "[redacted password hash]")
        for value in all_strings(redacted):
            self.assertIsNone(EMAIL_RE.search(value), value)

        safe_tar_from_json = self.dir / "from-json.tar"
        result = self.run_tool("redact", source_json, "--out", safe_tar_from_json, "--json")
        self.assertEqual(result.returncode, 0, result.stderr + result.stdout)
        self.assertEqual(json.loads(result.stdout)["mediaFiles"], 0)
        with tarfile.open(safe_tar_from_json, "r:*") as archive:
            self.assertEqual(archive.getnames(), ["db.json"])

        data_dir = self.dir / "data"
        make_dir(data_dir, db, media={MEDIA_A: PNG})
        safe_dir_tar = self.dir / "from-dir.tar"
        result = self.run_tool("redact", data_dir, "--out", safe_dir_tar, "--json")
        self.assertEqual(result.returncode, 0, result.stderr + result.stdout)
        summary = json.loads(result.stdout)
        self.assertEqual(summary["mediaFiles"], 1)
        with tarfile.open(safe_dir_tar, "r:*") as archive:
            self.assertEqual(sorted(archive.getnames()), ["db.json", f"media/{MEDIA_A}"])
            self.assertEqual(archive.extractfile(f"media/{MEDIA_A}").read(), PNG)

    def test_redact_refuses_unsafe_outputs_and_bad_sources(self):
        archive = self.dir / "source.tar"
        make_tar(archive, rich_db())
        original = archive.read_bytes()

        missing = self.run_tool("redact", archive)
        self.assertEqual(missing.returncode, 2)
        self.assertIn("--out", missing.stderr)

        wrong_suffix = self.run_tool("redact", archive, "--out", self.dir / "safe.txt")
        self.assertEqual(wrong_suffix.returncode, 2)
        self.assertIn(".tar or .json", wrong_suffix.stderr)
        self.assertFalse((self.dir / "safe.txt").exists())

        same = self.run_tool("redact", archive, "--out", archive)
        self.assertEqual(same.returncode, 2)
        self.assertIn("different from the source backup", same.stderr)
        self.assertEqual(archive.read_bytes(), original)

        data_dir = self.dir / "data"
        make_dir(data_dir, rich_db(), media={MEDIA_A: PNG})
        before_dir_db = (data_dir / "db.json").read_bytes()
        same_dir = self.run_tool("redact", data_dir, "--out", data_dir / "db.json")
        self.assertEqual(same_dir.returncode, 2)
        self.assertIn("different from the source backup", same_dir.stderr)
        self.assertEqual((data_dir / "db.json").read_bytes(), before_dir_db)

        bad = self.dir / "bad.json"
        bad.write_text("{not json", encoding="utf-8")
        result = self.run_tool("redact", bad, "--out", self.dir / "safe.json", "--json")
        self.assertEqual(result.returncode, 2)
        self.assertIn("not valid JSON", json.loads(result.stdout)["error"])

    def test_check_passes_recent_tar_backup_json(self):
        archive = self.dir / "recent.tar"
        make_tar(archive, base_db())
        result = self.run_tool("check", archive, "--json", "--timeout", "20")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        report = json.loads(result.stdout)
        self.assertTrue(report["ok"])
        self.assertEqual(report["failures"], [])
        self.assertEqual(Path(report["backup"]), archive)
        self.assertTrue(report["steps"]["age"]["ok"])
        self.assertTrue(report["steps"]["audit"]["ok"])
        self.assertEqual(report["steps"]["audit"]["warnings"], 0)
        restore = report["steps"]["restore"]
        self.assertTrue(restore["ok"], restore)
        self.assertEqual(restore["restoreMode"], "tar")
        self.assertEqual(restore["expected"], {"users": 2, "live": 1, "submissions": 2, "reports": 1, "media": 1})
        self.assertEqual(restore["restored"]["users"], 3)
        self.assertEqual(restore["restored"]["live"], 1)
        self.assertEqual(restore["restored"]["media"], 1)
        self.assertIn("with matching bytes", restore["message"])

    def test_check_human_output_for_pass_and_fail(self):
        archive = self.dir / "fresh.tar"
        make_tar(archive, base_db())
        passed = self.run_tool("check", archive, "--timeout", "20")
        self.assertEqual(passed.returncode, 0, passed.stdout + passed.stderr)
        self.assertIn("PASS  age", passed.stdout)
        self.assertIn("PASS  audit", passed.stdout)
        self.assertIn("PASS  restore", passed.stdout)
        self.assertIn("PASS: backup check passed.", passed.stdout)

        stale = self.dir / "stale.tar"
        make_tar(stale, base_db(), mtime=time.time() - 30 * 3600)
        failed = self.run_tool("check", stale, "--max-age-hours", "24", "--timeout", "20")
        self.assertEqual(failed.returncode, 1, failed.stdout + failed.stderr)
        self.assertIn("FAIL  age", failed.stdout)
        self.assertIn("Make a new backup.", failed.stdout)
        self.assertIn("PASS  audit", failed.stdout)
        self.assertIn("PASS  restore", failed.stdout)
        self.assertIn("FAIL: backup check found 1 problem(s).", failed.stdout)

    def test_check_strict_audit_warning_fails_even_when_restore_works(self):
        db = base_db()
        db["stats"]["c-ts-gone"] = {"total": {"views": 1, "adds": 0, "connects": 0}, "daily": {}}
        archive = self.dir / "warning.tar"
        make_tar(archive, db)
        result = self.run_tool("check", archive, "--json", "--timeout", "20")
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        report = json.loads(result.stdout)
        self.assertFalse(report["ok"])
        self.assertTrue(report["steps"]["age"]["ok"])
        self.assertFalse(report["steps"]["audit"]["ok"])
        self.assertEqual(report["steps"]["audit"]["warnings"], 1)
        self.assertEqual(report["steps"]["audit"]["issues"][0]["code"], "stats.orphan")
        self.assertTrue(report["steps"]["restore"]["ok"], report["steps"]["restore"])
        self.assertTrue(any("Strict audit failed" in item for item in report["failures"]))

    def test_check_json_backup_restores_database_without_media(self):
        backup = self.dir / "backup.json"
        backup.write_text(json.dumps(base_db()), encoding="utf-8")
        result = self.run_tool("check", backup, "--json", "--timeout", "20")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        report = json.loads(result.stdout)
        self.assertTrue(report["ok"], report["steps"])
        restore = report["steps"]["restore"]
        self.assertEqual(restore["restoreMode"], "json")
        self.assertIsNone(restore["expected"]["media"])
        self.assertEqual(restore["restored"]["users"], 3)
        self.assertIn("JSON backups hold no media files", restore["message"])

    def test_check_uses_newest_backup_in_folder(self):
        folder = self.dir / "backups"
        folder.mkdir()
        old = folder / "teleforge-backup-old.tar"
        new = folder / "teleforge-backup-new.tar"
        make_tar(old, base_db(), mtime=time.time() - 7200)
        db = base_db()
        db["users"].append(user("usr_new", "new@example.test", "New Maker"))
        make_tar(new, db, mtime=time.time() - 3600)
        old_stamp = time.time() - 7200
        os.utime(old, (old_stamp, old_stamp))
        result = self.run_tool("check", folder, "--json", "--timeout", "20")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        report = json.loads(result.stdout)
        self.assertEqual(Path(report["backup"]), new)
        self.assertEqual(report["steps"]["restore"]["expected"]["users"], 3)
        self.assertEqual(report["steps"]["restore"]["restored"]["users"], 4)

    def test_check_missing_node_fails_restore_step_clearly(self):
        archive = self.dir / "fresh.tar"
        make_tar(archive, base_db())
        result = self.run_tool("check", archive, "--node", "definitely-not-a-node-program", "--json", "--timeout", "20")
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        report = json.loads(result.stdout)
        self.assertFalse(report["ok"])
        self.assertTrue(report["steps"]["age"]["ok"])
        self.assertTrue(report["steps"]["audit"]["ok"])
        self.assertFalse(report["steps"]["restore"]["ok"])
        self.assertIn("Node.js was not found", report["steps"]["restore"]["message"])
        self.assertTrue(any("Restore test failed" in item for item in report["failures"]))

    def test_check_reports_missing_backup_in_empty_folder(self):
        folder = self.dir / "empty"
        folder.mkdir()
        result = self.run_tool("check", folder, "--json")
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        report = json.loads(result.stdout)
        self.assertFalse(report["ok"])
        self.assertIsNone(report["backup"])
        self.assertTrue(report["steps"]["audit"]["skipped"])
        self.assertTrue(report["steps"]["restore"]["skipped"])
        self.assertIn("No .tar or .json backup files found", report["failures"][0])

    def test_check_links_policy_problems_without_network(self):
        tool = load_tool_module()
        db = base_db()
        db["published"] = [
            live_listing("c-ts-bad1", "http://t.me/relay_bot", "https://localhost/privacy"),
            live_listing("c-ts-bad2", "https://chrome.google.com/webstore/detail/not-an-addon", "http://example.test/privacy"),
            live_listing("c-ts-bad3", "https://example.test/tool", ""),
            live_listing("c-ts-bad4", "https://t.me/ab", "ftp://example.test/privacy"),
            live_listing("c-ts-bad5", "https://t.me/relay_bot?start=bad%20code", "https://user:pass@example.test/privacy"),
            live_listing(
                "c-ts-bad6",
                "https://chromewebstore.google.com/detail/relay/abcdefghijklmnopabcdefghijklmnop/extra",
                "https://[bad",
            ),
            live_listing("c-ts-bad7", "https://user:pass@t.me/relay_bot", "http://example.test/privacy"),
        ]
        archive = self.dir / "bad-links.tar"
        make_tar(archive, db)
        before = json.dumps(db, sort_keys=True)
        store = tool.load_source(str(archive))
        fetcher = FakeFetcher({})
        report = tool.check_links(store, fetcher=fetcher)
        self.assertEqual(fetcher.calls, [])
        self.assertFalse(report["ok"])
        codes = {issue["code"] for issue in report["issues"]}
        for code in (
            "link.not_https",
            "link.credentials",
            "link.not_allowed",
            "link.telegram_bot",
            "link.telegram_start",
            "link.store_path",
            "privacy.not_https",
            "privacy.unsafe_host",
            "privacy.missing",
            "privacy.credentials",
            "privacy.invalid",
        ):
            self.assertIn(code, codes)
        self.assertEqual(report["counts"]["listings"], 7)
        self.assertEqual(report["counts"]["links"], 0)
        self.assertEqual(report["counts"]["privacyPages"], 0)
        self.assertEqual(report["counts"]["urls"], 0)
        self.assertEqual(json.dumps(store.db, sort_keys=True), before)
        for issue in report["issues"]:
            self.assertTrue(issue["samples"])

    def test_check_links_network_problems_redirects_and_timeouts(self):
        tool = load_tool_module()
        db = base_db()
        slow_privacy = "https://slow.example.test/privacy"
        routes = {
            "https://t.me/relay_bot": page(200, TELEGRAM_LIVE_BODY),
            "https://example.test/privacy": redirect("https://example.test/privacy-policy"),
            "https://example.test/privacy-policy": page(200),
            "https://chromewebstore.google.com/detail/relay/abcdefghijklmnopabcdefghijklmnop": redirect(
                "http://chromewebstore.google.com/detail/relay/abcdefghijklmnopabcdefghijklmnop"
            ),
            "https://t.me/dead_bot": page(200, TELEGRAM_MISSING_BODY),
            slow_privacy: TimeoutError("timed out"),
            "https://addons.mozilla.org/firefox/addon/relay/": page(404),
            "https://www.example.test/privacy": redirect("https://privacy.example.test/policy"),
            "https://privacy.example.test/policy": page(200),
            "https://microsoftedge.microsoft.com/addons/detail/relay/abc": redirect("https://example.test/elsewhere"),
            "https://example.test/elsewhere": page(200),
            "https://example.test/loop": redirect("https://example.test/loop"),
        }
        db["published"] = [
            live_listing("c-ts-net1", "https://t.me/relay_bot", "https://example.test/privacy"),
            live_listing(
                "c-ts-net2",
                "https://chromewebstore.google.com/detail/relay/abcdefghijklmnopabcdefghijklmnop",
                slow_privacy,
            ),
            live_listing("c-ts-net3", "https://t.me/dead_bot", "https://www.example.test/privacy"),
            live_listing("c-ts-net4", "https://addons.mozilla.org/firefox/addon/relay/", "https://example.test/loop"),
            live_listing(
                "c-ts-net5",
                "https://microsoftedge.microsoft.com/addons/detail/relay/abc",
                "https://example.test/privacy",
            ),
            live_listing("c-ts-net6", "https://t.me/relay_bot", "https://example.test/privacy"),
        ]
        archive = self.dir / "network-links.tar"
        make_tar(archive, db)
        store = tool.load_source(str(archive))
        fetcher = FakeFetcher(routes)
        report = tool.check_links(store, fetcher=fetcher)
        self.assertFalse(report["ok"])
        self.assertEqual(report["counts"]["listings"], 6)
        self.assertEqual(report["counts"]["links"], 6)
        self.assertEqual(report["counts"]["privacyPages"], 6)
        self.assertEqual(report["counts"]["urls"], 9)
        self.assertEqual(len(fetcher.calls), 12)
        self.assertEqual(fetcher.calls.count("https://t.me/relay_bot"), 1)
        self.assertEqual(fetcher.calls.count("https://example.test/privacy"), 1)
        by_code = {}
        for issue in report["issues"]:
            by_code.setdefault(issue["code"], []).append(issue)
        self.assertIn("privacy.redirect", by_code)
        privacy_redirects = by_code["privacy.redirect"]
        same_site = [item for item in privacy_redirects if item.get("url") == "https://example.test/privacy"][0]
        self.assertEqual(same_site["severity"], "warning")
        self.assertEqual(same_site["count"], 3)
        self.assertIn("https://example.test/privacy-policy", same_site["message"])
        moved = [item for item in privacy_redirects if item.get("url") == "https://www.example.test/privacy"][0]
        self.assertIn("The page is on another site.", moved["message"])

        self.assertEqual(by_code["link.redirect_not_https"][0]["severity"], "error")
        self.assertIn("http://chromewebstore.google.com", by_code["link.redirect_not_https"][0]["message"])
        self.assertIn("did not answer within 10 seconds", by_code["privacy.timeout"][0]["message"])
        self.assertIn("Telegram shows no account", by_code["link.telegram_missing"][0]["message"])
        self.assertIn("answered HTTP 404", by_code["link.status"][0]["message"])
        self.assertIn("redirects in a loop", by_code["privacy.redirect_loop"][0]["message"])
        self.assertIn("not an official Edge Add-ons page", by_code["link.redirect_offsite"][0]["message"])
        self.assertEqual(report["errors"], 6)
        self.assertEqual(report["warnings"], 4)

    def test_check_links_passes_with_redirect_warning_and_same_store_redirect(self):
        tool = load_tool_module()
        db = base_db()
        routes = {
            "https://chrome.google.com/webstore/detail/relay/abcdefghijklmnopabcdefghijklmnop": redirect(
                "https://chromewebstore.google.com/detail/relay/abcdefghijklmnopabcdefghijklmnop"
            ),
            "https://chromewebstore.google.com/detail/relay/abcdefghijklmnopabcdefghijklmnop": page(200),
            "https://example.test/privacy": page(200),
            "https://t.me/relay_bot": page(200, TELEGRAM_LIVE_BODY),
            "https://example.test/privacy-redirected": page(200),
        }
        db["published"] = [
            live_listing(
                "c-ts-ok1",
                "https://chrome.google.com/webstore/detail/relay/abcdefghijklmnopabcdefghijklmnop",
                "https://example.test/privacy",
                name="Relay Store",
            ),
            live_listing("c-ts-ok2", "https://t.me/relay_bot", "https://example.test/privacy-redirected", name="Relay Bot"),
        ]
        archive = self.dir / "good-links.tar"
        make_tar(archive, db)
        store = tool.load_source(str(archive))
        report = tool.check_links(store, fetcher=FakeFetcher(routes))
        self.assertTrue(report["ok"], report["issues"])
        self.assertEqual(report["errors"], 0)
        self.assertEqual(report["warnings"], 1)
        self.assertEqual(report["issues"][0]["code"], "link.redirect")
        self.assertEqual(report["issues"][0]["severity"], "warning")
        self.assertIn("chromewebstore.google.com", report["issues"][0]["message"])
        self.assertIn("c-ts-ok1 (Relay Store)", report["issues"][0]["samples"])

        clean_routes = {
            "https://t.me/relay_bot": page(200, TELEGRAM_LIVE_BODY),
            "https://example.test/privacy": page(200),
        }
        db["published"] = [live_listing("c-ts-ok3", "https://t.me/relay_bot", "https://example.test/privacy")]
        clean = self.dir / "clean-links.tar"
        make_tar(clean, db)
        clean_report = tool.check_links(tool.load_source(str(clean)), fetcher=FakeFetcher(clean_routes))
        self.assertTrue(clean_report["ok"])
        self.assertEqual(clean_report["errors"], 0)
        self.assertEqual(clean_report["warnings"], 0)
        self.assertEqual(clean_report["issues"], [])

    def test_probe_url_reports_dns_tls_connect_and_redirect_limit(self):
        tool = load_tool_module()
        fetcher = FakeFetcher({"https://a.example.test/": tool.FetchError("dns", "missing")})
        self.assertEqual(tool.probe_url("https://a.example.test/", 5.0, fetcher=fetcher)["error"], "dns")
        fetcher = FakeFetcher({"https://b.example.test/": tool.FetchError("tls", "bad cert")})
        self.assertEqual(tool.probe_url("https://b.example.test/", 5.0, fetcher=fetcher)["error"], "tls")
        fetcher = FakeFetcher({"https://c.example.test/": OSError("refused")})
        self.assertEqual(tool.probe_url("https://c.example.test/", 5.0, fetcher=fetcher)["error"], "connect")
        routes = {}
        for index in range(4):
            routes[f"https://hop{index}.example.test/"] = redirect(f"https://hop{index + 1}.example.test/")
        routes["https://hop4.example.test/"] = page(200)
        fetcher = FakeFetcher(routes)
        result = tool.probe_url("https://hop0.example.test/", 5.0, max_redirects=2, fetcher=fetcher)
        self.assertEqual(result["error"], "redirect_limit")
        self.assertEqual(len(result["chain"]), 3)

    def test_check_links_cli_reports_policy_failures_without_network(self):
        db = base_db()
        db["published"] = [live_listing("c-ts-cli1", "http://t.me/relay_bot", "", name="Broken")]
        archive = self.dir / "cli-links.tar"
        make_tar(archive, db)
        result = self.run_tool("check-links", archive, "--json")
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        report = json.loads(result.stdout)
        self.assertFalse(report["ok"])
        codes = {issue["code"] for issue in report["issues"]}
        self.assertEqual(codes, {"link.not_https", "privacy.missing"})
        self.assertEqual(report["counts"]["urls"], 0)
        human = self.run_tool("check-links", archive)
        self.assertEqual(human.returncode, 1, human.stdout + human.stderr)
        self.assertIn("TeleForge live link check", human.stdout)
        self.assertIn("FAIL: 2 error(s), 0 warning(s).", human.stdout)
        self.assertIn("c-ts-cli1 (Broken)", human.stdout)
        missing = self.run_tool("check-links", self.dir / "missing.tar", "--json")
        self.assertEqual(missing.returncode, 2)
        self.assertIn("Source not found", json.loads(missing.stdout)["error"])


if __name__ == "__main__":
    unittest.main()
