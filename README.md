# TeleForge
(Disclaimer: This is vibe coded)

TeleForge is a storefront for Telegram bots, mini apps, and extensions. The server and site live in `teleforge/`; see [teleforge/files/LAUNCH.md](teleforge/files/LAUNCH.md) for the full feature and launch guide.

## Security checks

Run the security scan before a release:

```bash
python3 teleforge/tools/teleforge_security_scan.py --strict
```

The scan uses only the Python standard library. It looks for committed secrets, dependency and lockfile problems, and unsafe code patterns. `.github/workflows/security.yml` runs it with the Node.js tests and the Python store tool tests. See the **Security hardening batch** bullet in `teleforge/files/LAUNCH.md` for the passkey, two-reviewer approval, CSRF, backup encryption, and monitoring settings.

## Python store tools

`teleforge/tools/teleforge_store.py` is a small command-line toolkit for store operators. It needs Python 3.9 or newer and uses only the standard library. It reads the admin panel's `.tar` backup archive, an older `.json` database backup, or an unpacked data folder with `db.json` and `media/`.

### `audit` — check a backup before a restore

```bash
python3 teleforge/tools/teleforge_store.py audit teleforge-backup-20261225-1200.tar
```

The check reads the archive without extracting it. It looks for:

- broken archive entries: unexpected files, unsafe media names, links, duplicate files, empty or wrong-type media;
- damaged records: missing or duplicate account ids and emails, malformed password hashes, plaintext password fields, invalid submission and listing records;
- broken links between accounts, sessions, saved lists, submissions, live listings, showcase updates, media and notifications;
- missing showcase files, missing media records, and orphan statistics;
- warning signs: no active reviewer account, duplicate saves, unknown statuses, and files without a database record.

It exits with `0` when there are no errors, `1` when there are errors (or warnings with `--strict`), and `2` when the source cannot be read. Add `--json` for machine-readable output, for example in a scheduled backup check.

```bash
python3 teleforge/tools/teleforge_store.py audit backup.tar --json --strict
```

### `check` — automatic backup check and restore test

```bash
python3 teleforge/tools/teleforge_store.py check /path/to/backups --max-age-hours 24
```

The `check` command is made for a scheduled job. Give it one backup file, or a folder that holds backup files. A folder uses its newest `.tar` or `.json` file. The default folder is the current folder.

It runs three steps and prints a clear `PASS` or `FAIL` for each one:

1. **Age.** The newest backup must be no older than `--max-age-hours` (default 24). For a `.tar` archive, the age comes from the `db.json` time inside the archive. For a `.json` backup, the age comes from the file time.
2. **Strict audit.** The backup must pass the same checks as `audit` with zero errors and zero warnings.
3. **Restore test.** The tool starts a temporary TeleForge server on a free local port with a throwaway data folder and a throwaway reviewer account. It signs in, sends the backup to `POST /api/admin/restore`, and checks the restored counts, the admin panel, and every restored media file. The live store and its data folder are never touched. This step needs Node.js 18 or newer. Use `--server-dir` if `server.js` is in another folder, `--node` to choose the Node.js program, and `--timeout` to set the restore wait in seconds.

The command exits with `0` only when all three steps pass, and with `1` when any step fails. Add `--json` for a report with `ok`, `backup`, `steps.age`, `steps.audit`, `steps.restore`, and `failures`. A daily scheduled job can save that output or send it to an alert.

```bash
# Example: run every day at 06:00 and keep a JSON report.
0 6 * * * cd /srv/teleforge && python3 teleforge/tools/teleforge_store.py check /srv/backups --max-age-hours 24 --json > /var/log/teleforge-check.json
```

A `.json` backup test restores the database only, because JSON backups do not hold media files. Use a `.tar` archive to test media restore too.

### `check-links` — test live listing links on a schedule

```bash
python3 teleforge/tools/teleforge_store.py check-links /path/to/backups
python3 teleforge/tools/teleforge_store.py check-links data/db.json --json
```

The command reads the live listings from a backup, a database `.json` file, or a data folder. It never changes the store or the backup. For each live listing it checks:

- the listing link: it must be HTTPS, on an official Telegram host (`t.me`, `telegram.me`, or `telegram.dog`) with a real bot name, or on the Chrome Web Store, Edge Add-ons, or Firefox Add-ons with a real add-on address;
- the privacy page link: it must be HTTPS on a public host, and the page must load;
- the network answer: DNS, connections, TLS certificates, HTTP status codes, redirects, and timeouts.

A link that points to a local or private address is not fetched. Each link is checked once, even when more than one listing uses it. The command reports every problem with the listing id and name. Redirects to another site, a redirect on a Telegram or store link, and a privacy page that moved are warnings. Missing links, bad hosts, HTTP errors, dead Telegram accounts, redirect loops, and timeouts are errors.

Use `--timeout` to set the wait for each link in seconds (default 10), `--max-redirects` to set the redirect limit (default 5), and `--workers` to set how many links are checked at the same time (default 8). The command exits with `0` when there are no errors, `1` when any link has an error, and `2` when the source cannot be read. Add `--json` for a report with `ok`, `counts`, `errors`, `warnings`, and `issues`.

```bash
# Example: run every day at 07:00 and keep a JSON report.
0 7 * * * cd /srv/teleforge && python3 teleforge/tools/teleforge_store.py check-links /srv/backups --json > /var/log/teleforge-links.json
```

### `diff` — compare two backups

```bash
python3 teleforge/tools/teleforge_store.py diff old-backup.tar new-backup.tar
```

This lists count changes for accounts, saved entries, submissions, live listings, media, notices and other records. It also names added, removed and changed accounts, listings and submissions, including submission status changes, plus added and removed media files. It never prints password hashes or session tokens. Add `--json` for scripts.

### `export` — export live listings and statistics

```bash
python3 teleforge/tools/teleforge_store.py export data/db.json --format csv --out listings.csv
python3 teleforge/tools/teleforge_store.py export backup.tar --format json
```

The export has one row per live listing: id, reference, name, category, pitch, link, publish time, owner name, views, Add presses, Telegram connects, saved count, connected count, media count, scan status and risk score. Builder email addresses stay out unless you add `--include-emails`, because backups hold private account data. With `--out FILE`, the tool writes the file and prints a short JSON summary; without it, the CSV or JSON goes to standard output.

### `redact` — write a safe copy for support and debugging

```bash
python3 teleforge/tools/teleforge_store.py redact teleforge-backup.tar --out teleforge-safe.tar
python3 teleforge/tools/teleforge_store.py redact data --out teleforge-safe.json
```

The command writes a copy with the same database layout and record counts. It replaces these values with clear placeholders: account password hashes and salts, session hashes, password reset and email verification codes, reviewer invite codes, Telegram link IDs, usernames and names, Telegram connection IDs, Telegram tickets, reviewer sign-in codes, and email addresses. It also clears the server signing key. Email addresses inside free text, such as action log lines and notices, are replaced too. A `.tar` output copies `db.json` redacted and keeps the media files from the source archive or data folder unchanged. A `.json` output holds only the redacted database. The source file is never changed, and the command refuses to write over it. Add `--json` for a machine-readable summary. The copy cannot be restored because the password hashes are gone; keep it only for support and debugging.

## Website checks

`teleforge/tools/teleforge_webcheck.py` checks the website source (`teleforge/files/` and `teleforge/server.js`) before a release. It needs Python 3.9 or newer and uses only the standard library. It never changes a file.

```bash
python3 teleforge/tools/teleforge_webcheck.py
python3 teleforge/tools/teleforge_webcheck.py --json
```

It looks for:

- broken HTML references: duplicate ids and attributes, `<button>` without a type, missing `aria-controls`, `aria-labelledby`, `aria-describedby`, and `aria-owns` targets, label targets, `#anchor` targets, and SVG symbol names;
- missing local files, CSS or JS links without `?v=`, and the same asset referenced with different versions;
- CSS problems: unclosed blocks or comments, duplicate `@keyframes` names, and `var(--name)` without a definition (a fallback gives a warning);
- JavaScript syntax errors (checked with Node.js; skipped with a warning when Node.js is not installed);
- element ids used by `app.js` and `features.js` that do not exist;
- frontend `apiFetch` and `fetch` paths that have no route in `server.js`;
- `<img>` tags without `alt`, and script image templates with `src` that do not load lazily;
- `target="_blank"` links without `rel="noopener"` or `rel="noreferrer"`.

It prints `PASS` or `FAIL` for each check, exits with `0` when there are no errors and `1` when there are errors, and uses `2` when the website folder cannot be read. Add `--json` for a report with `ok`, `checks`, `errors`, and `warnings`.

## Tests

```bash
python3 -m unittest discover -s tests -p "test_*.py"
```

The Python tests live in `teleforge/tests/test_store_tools.py` and `teleforge/tests/test_webcheck.py` and need no network or extra packages. The `check` tests start a real temporary TeleForge server, so they also need Node.js 18 or newer. The web check tests run the tool on the repository and on small temporary pages; when Node.js is installed, they also check JavaScript syntax.
