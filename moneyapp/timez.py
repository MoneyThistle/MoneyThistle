"""Times and timezones (rule 127, Package I finding 46).

Records belong to no place: every time stored with a record (when an entry was made, a change
in the history, a backup in the log, a receipt added, a connection asked for) is UTC, written as
YYYY-MM-DDTHH:MM:SS with no zone suffix. Each person sees times in their own timezone (Settings,
defaulting to the install's zone or the one an administrator chose for everyone), with the zone
named; the screens convert them, so a person who moves changes their setting and nothing stored
changes.

Dates are not times: what counts as today (bills due, the budget month, automatic entries and
everything the server does on its own) stays on the install's clock, the same for everyone in a
household whatever zone each person views in.

Machine-readable records keep their own form (rule 127's exception): backup file names and ids
(their stamp is the install's clock when the backup was made), backup manifests and *_utc
fields are never converted or relabelled.
"""

import datetime as dt
import os
import re

STAMP_RE = re.compile(r"^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$")
ZONE_RE = re.compile(r"^(UTC|GMT|[A-Za-z][A-Za-z0-9_+\-]*(/[A-Za-z0-9_+\-]+){1,3})$")

# The time columns, by table, in the people file and in each money file (whichever exist).
STAMP_COLUMNS = {
    "transactions": ("created",),
    "attachments": ("added",),   # (orphaned: SQLite's datetime('now'), UTC already)
    "backup_log": ("at",),
    "changes": ("at",),
    "environments": ("created",),
    "users": ("created",),
    "links": ("created", "approved", "ended"),
    "shares": ("created", "accepted", "ended"),
}
DONE_KEY = "times_utc_v1"


def utc_stamp():
    """Now, to store: UTC."""
    return dt.datetime.now(dt.timezone.utc).replace(tzinfo=None).isoformat(timespec="seconds")


def utc_cutoff(days):
    """A stored stamp `days` ago (for clearing old records)."""
    return (dt.datetime.now(dt.timezone.utc).replace(tzinfo=None) - dt.timedelta(days=days)).isoformat(timespec="seconds")


def local_to_utc(s):
    """A naive stamp on the install's clock (how times were stored before), as UTC. Anything that
    isn't such a stamp comes back as it was."""
    if not isinstance(s, str) or not STAMP_RE.match(s):
        return s
    if s[10] == " ":
        # (SQLite's own datetime('now') writes "YYYY-MM-DD HH:MM:SS", in UTC already: only its form changes)
        return s.replace(" ", "T", 1)[:19]
    try:
        naive = dt.datetime.fromisoformat(s.replace(" ", "T"))
        return naive.astimezone(dt.timezone.utc).replace(tzinfo=None).isoformat(timespec="seconds")
    except (ValueError, OverflowError, OSError):
        return s


def local_naive_to_utc_iso(naive):
    """A naive datetime on the install's clock (a backup file's name), as UTC ISO with Z."""
    try:
        return naive.astimezone(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    except (ValueError, OverflowError, OSError):
        return naive.isoformat(timespec="seconds")


def migrate(db, done, mark):
    """The one-time conversion at the upgrade: every stored time read on the install's clock and
    written as UTC, so each reads at the same instant afterwards. `done()` says whether this file
    was converted already; `mark()` records that it has been. Returns how many were converted."""
    if done():
        return 0
    n = 0
    tables = {r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    for table, cols in STAMP_COLUMNS.items():
        if table not in tables:
            continue
        have = {r[1] for r in db.execute(f"PRAGMA table_info({table})")}
        for col in cols:
            if col not in have:
                continue
            rows = db.execute(f"SELECT rowid, {col} FROM {table} WHERE {col} IS NOT NULL").fetchall()
            for rid, v in rows:
                nv = local_to_utc(v)
                if nv != v:
                    db.execute(f"UPDATE {table} SET {col}=? WHERE rowid=?", (nv, rid))
                    n += 1
    mark()
    return n


def install_offset_minutes():
    """The install clock's offset from UTC now, in minutes (what counts as today, for the screens)."""
    off = dt.datetime.now().astimezone().utcoffset()
    return int(off.total_seconds() // 60) if off is not None else 0


def install_timezone():
    """The install's timezone by name (IANA, like America/New_York), or "" when it can't be told
    (the screens then use the browser's own). From TZ (Docker, Unraid), then the system's setting."""
    tz = (os.environ.get("TZ") or "").strip().lstrip(":")
    if tz.startswith("/") and "zoneinfo/" in tz:
        tz = tz.split("zoneinfo/", 1)[1]
    if valid_zone(tz):
        return tz
    try:
        with open("/etc/timezone", encoding="utf-8") as f:
            tz = f.read().strip()
        if valid_zone(tz):
            return tz
    except OSError:
        pass
    try:
        p = os.path.realpath("/etc/localtime")
        if "zoneinfo/" in p:
            tz = p.split("zoneinfo/", 1)[1]
            if valid_zone(tz):
                return tz
    except OSError:
        pass
    return ""


def valid_zone(tz):
    """Whether a timezone name looks like one (the browser checks it really exists)."""
    return bool(tz) and len(tz) <= 64 and bool(ZONE_RE.match(tz))
