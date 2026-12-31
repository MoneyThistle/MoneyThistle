"""People, environments and the connections between them.

- Every person signs in with their own user name and password.
- An environment is a separate money file (its own accounts, categories, bills,
  budget). People are members of an environment as owner, editor or viewer;
  someone who isn't a member can't see anything in it.
- A connection links one account in one environment with one account in another,
  so money can be transferred between them. It is proposed by an owner of one side
  and only works after an owner of the other side approves it (and picks the
  account). Either side's owner can end it.

All of this lives in system.db next to the money files. The first environment keeps
the original money file (money.db), so existing data simply becomes "Personal".
"""

import base64
import contextlib
import datetime as dt
import hashlib
import hmac
import io
import json
import os
import re
import secrets
import sqlite3
import tempfile
import threading
import time
import uuid
import zipfile

from . import passwords
from .passwords import check_new_password
from .store import KIND_SIGN, ApiError, Store, db_bytes, parse_date, to_cents, typed_amount

ROLES = {"viewer": 1, "editor": 2, "owner": 3}

SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    display_name TEXT NOT NULL DEFAULT '',
    pw_hash TEXT NOT NULL,
    is_admin INTEGER NOT NULL DEFAULT 0,
    ui_json TEXT NOT NULL DEFAULT '{}',
    created TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created REAL NOT NULL,
    expires REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS environments (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    file TEXT NOT NULL,
    created TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS members (
    env_id INTEGER NOT NULL REFERENCES environments(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL,
    PRIMARY KEY (env_id, user_id)
);
CREATE TABLE IF NOT EXISTS links (
    id INTEGER PRIMARY KEY,
    env_a INTEGER NOT NULL, account_a INTEGER NOT NULL,
    env_b INTEGER NOT NULL, account_b INTEGER,
    status TEXT NOT NULL,            -- pending | active | declined | ended
    created_by INTEGER, created TEXT NOT NULL,
    approved_a_by INTEGER, approved_b_by INTEGER, approved TEXT,
    ended_by INTEGER, ended TEXT,
    note TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS shares (
    id INTEGER PRIMARY KEY,
    env_a INTEGER NOT NULL, account_a INTEGER NOT NULL,   -- where the account lives
    env_b INTEGER NOT NULL,                               -- where it also shows up
    access TEXT NOT NULL,            -- view | edit
    include_bills INTEGER NOT NULL DEFAULT 0,   -- also share its bills & deposits
    status TEXT NOT NULL,            -- pending | active | declined | ended
    created_by INTEGER, created TEXT NOT NULL,
    approved_by INTEGER, approved TEXT,
    ended_by INTEGER, ended TEXT,
    note TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS backup_log (
    id INTEGER PRIMARY KEY, at TEXT NOT NULL, kind TEXT NOT NULL, destination TEXT NOT NULL,
    name TEXT NOT NULL, ok INTEGER NOT NULL, message TEXT NOT NULL DEFAULT ''
);
"""

SESSION_DAYS = 30
IDLE_MINUTES = 60      # a sign-in not kept on the device ends after this long unused
LOGIN_TRIES = 10       # wrong passwords from one address...
LOGIN_WINDOW = 600     # ...within this many seconds, then it must wait
PBKDF2_ROUNDS = 200_000


def hash_password(pw):
    salt = secrets.token_bytes(16)
    dk = hashlib.pbkdf2_hmac("sha256", pw.encode(), salt, PBKDF2_ROUNDS)
    return f"pbkdf2${PBKDF2_ROUNDS}${base64.b64encode(salt).decode()}${base64.b64encode(dk).decode()}"


def check_password(pw, stored):
    try:
        _, rounds, salt, dk = stored.split("$")
        got = hashlib.pbkdf2_hmac("sha256", pw.encode(), base64.b64decode(salt), int(rounds))
        return hmac.compare_digest(got, base64.b64decode(dk))
    except Exception:
        return False


# Signing in with a user name nobody has still checks the password, against this hash of a random
# value nobody knows, so a wrong name takes as long as a wrong password (card 17). The answer is
# thrown away: that sign-in always fails.
DUMMY_HASH = hash_password(secrets.token_urlsafe(32))


# The only database names a backup can hold: system.db, money.db and envs/env-<number>.db.
BACKUP_DB = re.compile(r"system\.db|money\.db|envs/env-[0-9]+\.db")


def check_databases(files):
    """Card 16: every money file (and system.db) in a backup opens as a database and passes SQLite's
    integrity check, before anything here is touched. files: {name: bytes}. Each is written to a
    temporary file of its own (never one of the live ones) and opened there. Raises ApiError naming
    no internals when one doesn't."""
    for name, data in files.items():
        if not data.startswith(b"SQLite format 3\x00") or not BACKUP_DB.fullmatch(name):
            raise ApiError("That backup could not be read")
        fd, tmp = tempfile.mkstemp(prefix=".restore-check-", suffix=".db")
        try:
            with os.fdopen(fd, "wb") as f:
                f.write(data)
            con = None
            try:
                con = sqlite3.connect(tmp)
                ok = con.execute("PRAGMA integrity_check").fetchall() == [("ok",)]
            except sqlite3.Error:
                ok = False
            finally:
                if con is not None:
                    con.close()
        finally:
            try:
                os.remove(tmp)
            except OSError:
                pass
        if not ok:
            raise ApiError(f"That backup is damaged ({name} failed its check), so nothing was restored")


def backup_files(data):
    """The files a decrypted backup puts back, checked (card 16), without opening anything here:
    (kind, files, attachments) where kind is "zip" (files: {name: bytes} of every database, and
    attachments: [(sha, bytes)]) or "db" (an older backup of one money file: files {None: bytes}).
    The same checks for every restore: the web, the backup page and main.py --restore."""
    if data[:2] == b"PK":
        try:
            with zipfile.ZipFile(io.BytesIO(data)) as z:
                names = z.namelist()
                if "system.db" not in names:
                    raise ApiError("That zip is not a MoneyThistle backup")
                # A restore puts back the data, not the program: this version must be at least
                # as new as the one that made the backup (newer ones read older data fine).
                made_by = backup_version(z)
                from .version import VERSION, newer
                if made_by and newer(made_by, VERSION):
                    raise ApiError(f"This backup was made by MoneyThistle {made_by}, newer than this one ({VERSION}). "
                                   f"Update MoneyThistle to {made_by} or later first, then restore it.")
                files = {n: z.read(n) for n in names if n.endswith(".db")}
                from . import attachments
                att = [(n.split("/", 1)[1], z.read(n)) for n in names if n.startswith("attachments/")
                       and attachments.SHA_RE.match(n.split("/", 1)[1])]
        except (zipfile.BadZipFile, zipfile.LargeZipFile, OSError, EOFError, RuntimeError, NotImplementedError):
            raise ApiError("That backup could not be read")
        check_databases(files)
        return "zip", files, att
    if data.startswith(b"SQLite format 3\x00"):
        check_databases({"money.db": data})
        return "db", {None: data}, []
    raise ApiError("That file is not a backup from this app")


def write_backup_files(data_dir, files, att):
    """Put a checked zip backup's files into a data folder (every one replaced atomically). Used by
    System.restore_bytes once it has closed its own files, and by main.py --restore when the folder's
    databases are too damaged for MoneyThistle to open at all."""
    from . import attachments
    for sha, b in att:
        # (ones already here are the same file: each is named by its own SHA-256)
        p = attachments.path_for(data_dir, sha)
        if not os.path.exists(p):
            _write_atomic(p, b)
    # Environment files the backup doesn't have (made since) step aside: a later environment must
    # never open one of them.
    envs = os.path.join(data_dir, "envs")
    stamp = time.strftime("%Y%m%d-%H%M%S", time.gmtime())
    for n in sorted(os.listdir(envs)) if os.path.isdir(envs) else []:
        if n.endswith(".db") and "envs/" + n not in files:
            os.replace(os.path.join(envs, n), os.path.join(envs, f"{n}.before-restore-{stamp}"))
    for n, b in files.items():
        _write_atomic(os.path.join(data_dir, n), b)


def _write_atomic(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=os.path.dirname(path))
    with os.fdopen(fd, "wb") as f:
        f.write(data)
    os.replace(tmp, path)


def _now():
    """Now, to store: UTC (rule 127; see timez)."""
    from .timez import utc_stamp
    return utc_stamp()


def backup_version(z):
    """The MoneyThistle version that made a backup zip (None for backups older than 1.0.0)."""
    try:
        return json.loads(z.read("moneythistle-backup.json")).get("version")
    except Exception:
        return None


class System:
    def __init__(self, data_dir):
        self.data_dir = os.path.abspath(data_dir)
        os.makedirs(os.path.join(self.data_dir, "envs"), exist_ok=True)
        self.path = os.path.join(self.data_dir, "system.db")
        self.lock = threading.RLock()
        self.stores = {}
        self._auto_ran = {}   # environment -> when automatic items were last recorded
        self._dirty = None
        self._last = None
        self._open()

    # ----- files ----------------------------------------------------------
    def _open(self):
        self.db = sqlite3.connect(self.path, check_same_thread=False)
        self.db.row_factory = sqlite3.Row
        self.db.execute("PRAGMA foreign_keys = ON")
        self.db.executescript(SCHEMA)
        share_cols = {r[1] for r in self.db.execute("PRAGMA table_info(shares)")}
        if "include_bills" not in share_cols:
            self.db.execute("ALTER TABLE shares ADD COLUMN include_bills INTEGER NOT NULL DEFAULT 0")
        if "target_user_id" not in share_cols:
            # Shares go to a person, who picks the environment (env_b = 0 until then).
            self.db.execute("ALTER TABLE shares ADD COLUMN target_user_id INTEGER")
        if "remember" not in {r[1] for r in self.db.execute("PRAGMA table_info(sessions)")}:
            # "Keep me signed in on this device" (30 days); otherwise a sign-in ends when the
            # browser closes or after IDLE_MINUTES without use. Earlier sign-ins were kept.
            self.db.execute("ALTER TABLE sessions ADD COLUMN remember INTEGER NOT NULL DEFAULT 1")
            self.db.execute("ALTER TABLE sessions ADD COLUMN last_used REAL")
        if "email" not in {r[1] for r in self.db.execute("PRAGMA table_info(users)")}:
            # Where "forgot my password" links (and notices of a changed password) go.
            self.db.execute("ALTER TABLE users ADD COLUMN email TEXT NOT NULL DEFAULT ''")
        if "home_address" not in {r[1] for r in self.db.execute("PRAGMA table_info(users)")}:
            # Their home address: a card in an environment they own can use it as its billing address.
            self.db.execute("ALTER TABLE users ADD COLUMN home_address TEXT NOT NULL DEFAULT ''")
        from . import history
        history.setup(self.db)   # the change history (who changed what)
        # Links that let someone who forgot their password set a new one: only the hash
        # of each is kept; each works once, for a short time.
        self.db.execute("CREATE TABLE IF NOT EXISTS password_resets (token_hash TEXT PRIMARY KEY, "
                        "user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, "
                        "created REAL NOT NULL, expires REAL NOT NULL)")
        # Choices an administrator makes for everyone on this MoneyThistle (key -> text).
        self.db.execute("CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
        # Wrong passwords per address, recently (to slow down guessing; see login).
        self.db.execute("CREATE TABLE IF NOT EXISTS login_failures (addr TEXT NOT NULL, t REAL NOT NULL)")
        # Times are stored in UTC (rule 127): converted once from the install's clock.
        from . import timez
        timez.migrate(self.db, lambda: self.db.execute("SELECT 1 FROM app_settings WHERE key=?", (timez.DONE_KEY,)).fetchone(),
                      lambda: self.db.execute("INSERT OR REPLACE INTO app_settings(key,value) VALUES(?, '1')", (timez.DONE_KEY,)))
        if not self.q1("SELECT 1 FROM environments"):
            # The money file that existed before environments becomes "Personal".
            self.db.execute("INSERT INTO environments(name,file,created) VALUES('Personal','money.db',?)", (_now(),))
        self.db.commit()

    def q(self, sql, args=()):
        with self.lock:
            return [dict(r) for r in self.db.execute(sql, args).fetchall()]

    def q1(self, sql, args=()):
        with self.lock:
            r = self.db.execute(sql, args).fetchone()
            return dict(r) if r else None

    def exec(self, sql, args=()):
        with self.lock:
            cur = self.db.execute(sql, args)
            self.db.commit()
            self.changed()
            return cur.lastrowid

    def store(self, env_id):
        with self.lock:
            st = self.stores.get(env_id)
            if st:
                return st
            env = self.q1("SELECT * FROM environments WHERE id=?", (env_id,))
            if not env:
                raise ApiError("No such environment", 404)
            st = Store(os.path.join(self.data_dir, env["file"]))
            # One lock for the people file and every money file. Two locks taken in opposite
            # orders by two threads (a backup reading everything while an entry is saved and
            # its change recorded) waited for each other forever, and every page hung.
            st.lock = self.lock
            from . import history
            # Its changes go into the change history, under this environment.
            st.audit = lambda kind, oid, action, before, after, summary, _e=env_id: \
                history.record(self, _e, kind, oid, action, before, after, summary)
            self.stores[env_id] = st
            return st

    def close(self):
        with self.lock:
            for st in self.stores.values():
                st.close()
            self.stores = {}
            self.db.close()

    # Change tracking across every money file, for "back up after changes".
    def changed(self):
        now = time.time()
        if self._dirty is None:
            self._dirty = now
        self._last = now

    @property
    def dirty_since(self):
        ds = [self._dirty] + [s.dirty_since for s in list(self.stores.values())]
        ds = [d for d in ds if d is not None]
        return min(ds) if ds else None

    @dirty_since.setter
    def dirty_since(self, value):
        self._dirty = value
        for s in list(self.stores.values()):
            s.dirty_since = value

    @property
    def last_change(self):
        ls = [self._last] + [s.last_change for s in list(self.stores.values())]
        ls = [x for x in ls if x is not None]
        return max(ls) if ls else None

    # ----- backups of everything --------------------------------------------
    def snapshot_bytes(self, compress=True, made=None):
        """One zip with system.db and every environment's money file. `made`: the moment it was made
        (UTC, naive), the same one the backup's file name carries; now when left out."""
        from . import attachments
        # The money files are copied in one go (a consistent moment); the attached files,
        # which never change once written, are read afterwards without holding anything up.
        with self.lock:
            if self.db.in_transaction:   # (see Store.snapshot_bytes)
                self.db.commit()
            files = [("system.db", db_bytes(self.db))]
            for env in self.q("SELECT * FROM environments"):
                files.append((env["file"], self.store(env["id"]).snapshot_bytes()))
            shas = sorted(attachments.in_use(self))
        buf = io.BytesIO()
        method = zipfile.ZIP_DEFLATED if compress else zipfile.ZIP_STORED
        with zipfile.ZipFile(buf, "w", method) as z:
            for name, data in files:
                z.writestr(name, data)
            # Receipts and other attached files (photos and PDFs are compressed already).
            n_att = 0
            for sha in shas:
                p = attachments.path_for(self.data_dir, sha)
                if os.path.exists(p):
                    z.write(p, "attachments/" + sha, compress_type=zipfile.ZIP_STORED)
                    n_att += 1
            from .version import VERSION
            # (machine-readable, so explicitly UTC with its zone marked, the same moment as the backup's
            # file name: rule 127's exception covers records whose fields are explicitly UTC; audit
            # finding 53. Backups made before kept the install's clock, unmarked.)
            made = made or dt.datetime.now(dt.timezone.utc).replace(tzinfo=None)
            z.writestr("moneythistle-backup.json", json.dumps({"format": 2, "made": made.strftime("%Y-%m-%dT%H:%M:%SZ"),
                                                               "attachments": n_att,
                                                               "version": VERSION}))
        return buf.getvalue()

    @staticmethod
    def backup_info(data):
        """What a (decrypted) backup says about itself: version that made it, when, attachments."""
        if data[:2] != b"PK":
            return {}
        try:
            with zipfile.ZipFile(io.BytesIO(data)) as z:
                return json.loads(z.read("moneythistle-backup.json"))
        except Exception:
            return {}

    def restore_bytes(self, data):
        """Put a backup back: a zip of everything, or (older backups) one money file,
        which then replaces the Personal environment."""
        # Every database in it opens and passes SQLite's integrity check before any file here is
        # closed or replaced (card 16): a damaged backup leaves this install exactly as it was.
        kind, files, att = backup_files(data)
        with self.lock:
            if kind == "zip":
                self.close()
                try:
                    write_backup_files(self.data_dir, files, att)
                finally:
                    self._open()
            else:
                first = self.q1("SELECT * FROM environments ORDER BY id LIMIT 1")
                st = self.store(first["id"])
                with st.lock:
                    st.close()
                    try:
                        _write_atomic(st.path, files[None])
                    finally:
                        st.reopen()
            self.dirty_since = None

    def _write_atomic(self, path, data):
        _write_atomic(path, data)

    def log_backup(self, kind, destination, name, ok, message=""):
        with self.lock:
            self.db.execute("INSERT INTO backup_log(at,kind,destination,name,ok,message) VALUES(?,?,?,?,?,?)",
                            (_now(), kind, destination, name, int(ok), message[:500]))
            self.db.execute("DELETE FROM backup_log WHERE id NOT IN (SELECT id FROM backup_log ORDER BY id DESC LIMIT 200)")
            self.db.commit()

    def backup_log(self, n=30):
        return self.q("SELECT * FROM backup_log ORDER BY id DESC LIMIT ?", (n,))

    def backup_status(self):
        return {"last_ok": self.q1("SELECT * FROM backup_log WHERE ok=1 ORDER BY id DESC LIMIT 1"),
                "last": self.q1("SELECT * FROM backup_log ORDER BY id DESC LIMIT 1"),
                "pending_changes": self.dirty_since is not None}

    # ----- people -----------------------------------------------------------
    def has_users(self):
        return bool(self.q1("SELECT 1 FROM users"))

    def _check_new_user(self, username, password):
        if not re.fullmatch(r"[A-Za-z0-9._@-]{2,40}", username or ""):
            raise ApiError("User names are 2-40 letters, numbers or . _ @ -")
        check_new_password(password, self.password_rules())   # (finding 87 and card 18)

    def password_rules(self):
        """This installation's password options (card 18): the minimum length and which
        composition rules are on. The always-on rules have no setting."""
        try:
            saved = json.loads(self.app_setting("password_rules") or "{}")
        except ValueError:
            saved = {}
        try:
            return passwords.clean_rules(saved if isinstance(saved, dict) else {})
        except ApiError:
            return dict(passwords.DEFAULT_RULES)

    def set_password_rules(self, data):
        rules = passwords.clean_rules(dict(self.password_rules(), **(data or {})))
        self.set_app_setting("password_rules", json.dumps(rules))
        return rules

    SET_UP_ALREADY = "MoneyThistle is already set up; sign in instead"

    def create_user(self, username, password, display_name="", is_admin=False, detail="simple", only_first=False):
        """only_first: setting up, so only when nobody can sign in yet. The check and the insert
        happen together under the system's lock, so two setups at once make one administrator
        and the other is told it's already set up (card 12)."""
        self._check_new_user(username, password)
        pw_hash = hash_password(password)   # (slow: done before taking the lock)
        with self.lock:
            if only_first and self.has_users():
                raise ApiError(self.SET_UP_ALREADY, 403)
            if self.q1("SELECT 1 FROM users WHERE username=?", (username,)):
                raise ApiError("That user name is taken")
            first = not self.has_users()
            # New sign-ins start Simple (extras folded away); "full" shows everything.
            ui = json.dumps({"detail": "full" if detail == "full" else "simple"})
            uid = self.db.execute("INSERT INTO users(username,display_name,pw_hash,is_admin,created,ui_json) "
                                  "VALUES(?,?,?,?,?,?)",
                                  (username, display_name or username, pw_hash,
                                   int(is_admin or first), _now(), ui)).lastrowid
            if first:
                # The first person owns every environment that has no owner yet (the
                # existing money file).
                for env in self.q("SELECT id FROM environments"):
                    self.db.execute("INSERT OR IGNORE INTO members(env_id,user_id,role) VALUES(?,?,'owner')",
                                    (env["id"], uid))
            self.db.commit()
            self.changed()
        return uid

    def users(self):
        return self.q("SELECT id, username, display_name, email, is_admin, created FROM users ORDER BY username")

    def user(self, uid):
        return self.q1("SELECT id, username, display_name, email, home_address, is_admin, ui_json FROM users WHERE id=?", (uid,))

    @staticmethod
    def clean_email(v):
        v = (v or "").strip()
        if v and (len(v) > 200 or not re.fullmatch(r"[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+", v)):
            raise ApiError("That doesn't look like an email address", field="email")
        return v

    def set_password(self, uid, password):
        """A new password: every sign-in of that person ends, and unused reset links stop working.
        The same check as a new person's (finding 87); a password already set is never checked again."""
        check_new_password(password, self.password_rules())
        with self.lock:
            self.db.execute("UPDATE users SET pw_hash=? WHERE id=?", (hash_password(password), uid))
            self.db.execute("DELETE FROM sessions WHERE user_id=?", (uid,))
            self.db.execute("DELETE FROM password_resets WHERE user_id=?", (uid,))
            self.db.commit()
            self.changed()

    def update_user(self, uid, data, by_admin):
        u = self.user(uid)
        if not u:
            raise ApiError("No such person", 404)
        home = str(data.get("home_address") or "").strip()
        if len(home) > 300:
            raise ApiError("The home address is too long", field="home_address")
        if "home_address" in data and not by_admin:   # (each person's own to give)
            self.exec("UPDATE users SET home_address=? WHERE id=?", (home, uid))
        if "display_name" in data:
            self.exec("UPDATE users SET display_name=? WHERE id=?", ((data["display_name"] or u["username"]).strip(), uid))
        if "email" in data:
            self.exec("UPDATE users SET email=? WHERE id=?", (self.clean_email(data["email"]), uid))
        if data.get("password"):
            self.set_password(uid, data["password"])
        if by_admin and "is_admin" in data:
            if not data["is_admin"] and u["is_admin"] and \
                    self.q1("SELECT COUNT(*) n FROM users WHERE is_admin=1")["n"] <= 1:
                raise ApiError("Someone has to stay an administrator")
            self.exec("UPDATE users SET is_admin=? WHERE id=?", (int(bool(data["is_admin"])), uid))

    def delete_user(self, uid):
        u = self.user(uid)
        if not u:
            raise ApiError("No such person", 404)
        if u["is_admin"] and self.q1("SELECT COUNT(*) n FROM users WHERE is_admin=1")["n"] <= 1:
            raise ApiError("Someone has to stay an administrator")
        for env in self.q("SELECT env_id FROM members WHERE user_id=? AND role='owner'", (uid,)):
            if self.q1("SELECT COUNT(*) n FROM members WHERE env_id=? AND role='owner'", (env["env_id"],))["n"] <= 1:
                name = self.q1("SELECT name FROM environments WHERE id=?", (env["env_id"],))["name"]
                raise ApiError(f"Give \"{name}\" another owner first")
        self.exec("DELETE FROM users WHERE id=?", (uid,))
        for e in self.q("SELECT id FROM environments"):   # (a number can be used again: what they put off goes too)
            st = self.store(e["id"])
            with st.lock:
                st.db.execute("DELETE FROM snoozes WHERE user_id=?", (uid,))
                st.db.commit()

    # ----- forgotten passwords ------------------------------------------------------
    RESET_MINUTES = 30

    def start_reset(self, username, minutes=None):
        """A one-time link token for someone who forgot their password: (user, token), or
        None when there's no such person, they have no email address, or they've asked
        three times in the last hour. A welcome email's link lasts longer (minutes)."""
        u = self.q1("SELECT id, username, display_name, email FROM users WHERE username=?", ((username or "").strip(),))
        if not u or not u["email"]:
            return None
        now = time.time()
        with self.lock:
            self.db.execute("DELETE FROM password_resets WHERE expires < ?", (now,))
            if self.q1("SELECT COUNT(*) n FROM password_resets WHERE user_id=? AND created > ?",
                       (u["id"], now - 3600))["n"] >= 3:
                return None
            token = secrets.token_urlsafe(32)
            self.db.execute("INSERT INTO password_resets(token_hash,user_id,created,expires) VALUES(?,?,?,?)",
                            (self._th(token), u["id"], now, now + (minutes or self.RESET_MINUTES) * 60))
            self.db.commit()
        return u, token

    def reset_user(self, token):
        """Who a reset link is for (None when it's unknown, used or expired)."""
        r = self.q1("SELECT u.id, u.username, u.display_name, u.email FROM password_resets p "
                    "JOIN users u ON u.id=p.user_id WHERE p.token_hash=? AND p.expires>?",
                    (self._th(token or ""), time.time()))
        return r

    def finish_reset(self, token, password):
        u = self.reset_user(token)
        if not u:
            raise ApiError("This link has expired or was already used. Ask for a new one from the sign-in page.", 400)
        self.set_password(u["id"], password)
        return u

    def app_setting(self, key, default=None):
        r = self.q1("SELECT value FROM app_settings WHERE key=?", (key,))
        return r["value"] if r else default

    def set_app_setting(self, key, value):
        self.exec("INSERT INTO app_settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                  (key, str(value)))

    def ui_settings(self, uid):
        u = self.user(uid)
        try:
            return json.loads(u["ui_json"] or "{}")
        except ValueError:
            return {}

    def save_ui_settings(self, uid, s):
        self.exec("UPDATE users SET ui_json=? WHERE id=?", (json.dumps(s), uid))

    STALE_SETTINGS = ("Your settings were changed in another tab or window, so nothing was saved here. "
                      "Reload the page, then make your change again.")

    def change_ui_settings(self, uid, change, version=None):
        """The one way a request changes a person's settings: `change` gets the record as it is now and
        returns it changed. The lock is held from the read to the write, so of two saves at the same
        moment the second starts from what the first one saved (each writes the whole record). Look up
        anything else `change` needs before calling this. If it raises, nothing is written.
        Every write moves the record's version on (none kept yet: 0). `version`: the one the Settings
        form was loaded with; when it isn't the record's any more, the save is refused whole, under the
        same lock. A save of a single setting names none: its value was just chosen."""
        with self.lock:
            s = self.ui_settings(uid)
            now = int(s.get("version") or 0)
            if version is not None and str(version) != str(now):
                raise ApiError(self.STALE_SETTINGS, 409)
            s = change(s)
            s["version"] = now + 1
            self.save_ui_settings(uid, s)
            return s

    # ----- signing in -----------------------------------------------------------
    def login(self, username, password, addr="?", remember=True):
        # Guessing is slowed down: each wrong try waits, and after LOGIN_TRIES wrong tries from
        # one address in LOGIN_WINDOW seconds that address must wait. The count is kept in
        # system.db, so restarting MoneyThistle doesn't reset it.
        now = time.time()
        with self.lock:
            self.db.execute("DELETE FROM login_failures WHERE t < ?", (now - LOGIN_WINDOW,))
            n = self.db.execute("SELECT COUNT(*) FROM login_failures WHERE addr=?", (addr,)).fetchone()[0]
            self.db.commit()
        if n >= LOGIN_TRIES:
            raise ApiError("Too many tries. Wait a few minutes.", 429)
        u = self.q1("SELECT * FROM users WHERE username=?", (username or "",))
        if not u:
            check_password(password or "", DUMMY_HASH)   # (card 17: the same work; the answer is ignored)
        if not u or not check_password(password or "", u["pw_hash"]):
            with self.lock:
                self.db.execute("INSERT INTO login_failures(addr,t) VALUES(?,?)", (addr, now))
                self.db.commit()
            time.sleep(0.5)
            raise ApiError("Wrong user name or password", 401)
        with self.lock:
            self.db.execute("DELETE FROM login_failures WHERE addr=?", (addr,))
            self.db.commit()
        token = secrets.token_urlsafe(32)
        with self.lock:
            self.db.execute("DELETE FROM sessions WHERE expires < ?", (time.time(),))
            self.db.execute("INSERT INTO sessions(token_hash,user_id,created,expires,remember,last_used) "
                            "VALUES(?,?,?,?,?,?)", (self._th(token), u["id"], time.time(),
                                                    time.time() + SESSION_DAYS * 86400, int(bool(remember)), time.time()))
            self.db.commit()
        return token, u["id"]

    def _th(self, token):
        return hashlib.sha256(token.encode()).hexdigest()

    def session_user(self, token):
        if not token:
            return None
        now = time.time()
        s = self.q1("SELECT * FROM sessions WHERE token_hash=? AND expires > ?", (self._th(token), now))
        if not s:
            return None
        if not s.get("remember", 1):
            # Not kept on this device: it ends after a while without use, wherever the
            # browser restored it from (browsers that reopen their tabs keep its cookie).
            last = s.get("last_used") or s["created"]
            if now - last > IDLE_MINUTES * 60:
                self.logout(token)
                return None
            if now - last > 60:
                with self.lock:
                    self.db.execute("UPDATE sessions SET last_used=? WHERE token_hash=?", (now, s["token_hash"]))
                    self.db.commit()
        return self.user(s["user_id"])

    def logout(self, token):
        with self.lock:
            self.db.execute("DELETE FROM sessions WHERE token_hash=?", (self._th(token or ""),))
            self.db.commit()

    # ----- environments ---------------------------------------------------------
    def role(self, uid, env_id):
        r = self.q1("SELECT role FROM members WHERE env_id=? AND user_id=?", (env_id, uid))
        return r["role"] if r else None

    def require(self, uid, env_id, need):
        r = self.role(uid, env_id)
        if not r:
            raise ApiError("You don't have access to that environment", 403)
        if ROLES[r] < ROLES[need]:
            raise ApiError({"editor": "You can look but not change things here",
                            "owner": "Only an owner of this environment can do that"}[need], 403)
        return r

    def my_envs(self, uid):
        rows = self.q("SELECT e.id, e.name, m.role FROM environments e JOIN members m ON m.env_id=e.id "
                      "WHERE m.user_id=? ORDER BY e.id", (uid,))
        for r in rows:
            r["members"] = self.q("SELECT u.id, u.username, u.display_name, m.role FROM members m "
                                  "JOIN users u ON u.id=m.user_id WHERE m.env_id=? ORDER BY u.username", (r["id"],))
        return rows

    def all_env_names(self):
        return self.q("SELECT id, name FROM environments ORDER BY name")

    def _next_env_id(self):
        """The next environment number: above every one ever used here, going by the environments,
        the change history, connections, shares and the files in envs/ (deleted, reset and
        set-aside ones included), so a new environment never inherits another's file or history."""
        used = [self.q1(sql)["n"] or 0 for sql in (
            "SELECT MAX(id) n FROM environments", "SELECT MAX(env_id) n FROM changes",
            "SELECT MAX(MAX(env_a, env_b)) n FROM links", "SELECT MAX(MAX(env_a, env_b)) n FROM shares")]
        for f in os.listdir(os.path.join(self.data_dir, "envs")):
            m = re.match(r"env-([0-9]+)\.db", f)
            if m:
                used.append(int(m.group(1)))
        return max(used) + 1

    def create_env(self, uid, name):
        name = (name or "").strip()
        if not name:
            raise ApiError("Give the environment a name")
        with self.lock:
            eid = self._next_env_id()
            self.db.execute("INSERT INTO environments(id,name,file,created) VALUES(?,?,?,?)",
                            (eid, name, f"envs/env-{eid}.db", _now()))
            self.db.execute("INSERT INTO members(env_id,user_id,role) VALUES(?,?,'owner')", (eid, uid))
            self.db.commit()
            self.changed()
        self.store(eid)
        return eid

    def rename_env(self, env_id, name):
        if not (name or "").strip():
            raise ApiError("Give the environment a name")
        self.exec("UPDATE environments SET name=? WHERE id=?", (name.strip(), env_id))

    def delete_env(self, env_id):
        if self.q1("SELECT COUNT(*) n FROM environments")["n"] <= 1:
            raise ApiError("Keep at least one environment")
        env = self.q1("SELECT * FROM environments WHERE id=?", (env_id,))
        st = self.store(env_id)
        if st.accounts():
            raise ApiError("Delete or move its accounts first; this can't be undone")
        with self.lock:
            st.close()
            self.stores.pop(env_id, None)
            self.db.execute("UPDATE links SET status='ended', ended=? WHERE (env_a=? OR env_b=?) AND status IN ('pending','active')",
                            (_now(), env_id, env_id))
            self.db.execute("UPDATE shares SET status='ended', ended=? WHERE (env_a=? OR env_b=?) AND status IN ('pending','active')",
                            (_now(), env_id, env_id))
            self.db.execute("DELETE FROM environments WHERE id=?", (env_id,))
            self.db.execute("DELETE FROM changes WHERE env_id=?", (env_id,))   # (its history goes with it, as in reset_env)
            self.db.commit()
            self.changed()
        try:
            os.replace(os.path.join(self.data_dir, env["file"]), os.path.join(self.data_dir, env["file"] + ".deleted"))
        except OSError:
            pass

    def reset_env(self, env_id):
        """Start an environment over, as if new: an empty money file with the starting
        categories takes the place of the one there, which is kept beside it in the data folder
        (renamed "<file>.before-reset-<date-time>"), never deleted. Its connections and shares
        with other environments end and its change history goes. People, sign-ins, access,
        backup settings, other environments and the main currency stay as they are."""
        env = self.q1("SELECT * FROM environments WHERE id=?", (env_id,))
        if not env:
            raise ApiError("No such environment", 404)
        home = self.store(env_id).money_settings()["home"]
        with self.lock:
            st = self.stores.pop(env_id, None)
            if st:
                st.close()
            self.db.execute("UPDATE links SET status='ended', ended=? WHERE (env_a=? OR env_b=?) AND status IN ('pending','active')",
                            (_now(), env_id, env_id))
            self.db.execute("UPDATE shares SET status='ended', ended=? WHERE (env_a=? OR env_b=?) AND status IN ('pending','active')",
                            (_now(), env_id, env_id))
            try:
                self.db.execute("DELETE FROM changes WHERE env_id=?", (env_id,))
            except sqlite3.OperationalError:
                pass   # (no change history yet)
            self.db.commit()
            src = os.path.join(self.data_dir, env["file"])
            kept = src + ".before-reset-" + time.strftime("%Y%m%d-%H%M%S")
            for ext in ("", "-wal", "-shm"):
                if os.path.exists(src + ext):
                    os.replace(src + ext, kept + ext)
            st = self.store(env_id)   # a new file, with the starting categories
            if home != st.money_settings()["home"]:
                st.set_money_settings({"home": home})
            self.changed()
        return {"kept": os.path.basename(kept)}

    def set_member(self, env_id, username, role):
        if role not in ROLES:
            raise ApiError("Role must be owner, editor or viewer")
        u = self.q1("SELECT id FROM users WHERE username=?", ((username or "").strip(),))
        if not u:
            raise ApiError("No one has that user name. An administrator can add them under People.")
        cur = self.role(u["id"], env_id)
        if cur == "owner" and role != "owner" and self._owner_count(env_id) <= 1:
            raise ApiError("An environment needs at least one owner")
        self.exec("INSERT INTO members(env_id,user_id,role) VALUES(?,?,?) "
                  "ON CONFLICT(env_id,user_id) DO UPDATE SET role=excluded.role", (env_id, u["id"], role))

    def remove_member(self, env_id, user_id):
        if self.role(user_id, env_id) == "owner" and self._owner_count(env_id) <= 1:
            raise ApiError("An environment needs at least one owner")
        self.exec("DELETE FROM members WHERE env_id=? AND user_id=?", (env_id, user_id))

    def _owner_count(self, env_id):
        return self.q1("SELECT COUNT(*) n FROM members WHERE env_id=? AND role='owner'", (env_id,))["n"]

    def env_owner(self, env_id):
        """The environment's owner (the first, when it has several): their name and home address."""
        return self.q1("SELECT u.id, u.display_name, u.home_address FROM members m JOIN users u ON u.id=m.user_id "
                       "WHERE m.env_id=? AND m.role='owner' ORDER BY m.rowid LIMIT 1", (env_id,))

    def env_name(self, env_id):
        """The environment's name; when another environment has the same name (two
        people's "Personal"), its owner's name is added: "Personal · Alex"."""
        r = self.q1("SELECT name FROM environments WHERE id=?", (env_id,))
        if not r:
            return "?"
        if self.q1("SELECT COUNT(*) n FROM environments WHERE name=? COLLATE NOCASE", (r["name"],))["n"] > 1:
            o = self.env_owner(env_id)
            if o:
                return f"{r['name']} · {o['display_name']}"
        return r["name"]

    def account_name(self, env_id, account_id):
        if not account_id:
            return None
        try:
            r = self.store(env_id).q1("SELECT name FROM accounts WHERE id=?", (account_id,))
        except ApiError:
            return None
        return r["name"] if r else None

    # ----- connections between environments ----------------------------------------
    def _link_view(self, l, uid):
        a_role, b_role = self.role(uid, l["env_a"]), self.role(uid, l["env_b"])
        names = {u["id"]: u["display_name"] for u in self.users()}
        if (l.get("note") or "").startswith("via-share:"):
            l = {**l, "note": "made through a shared account (ends when the share ends)"}
        return {**l, "env_a_name": self.env_name(l["env_a"]), "env_b_name": self.env_name(l["env_b"]),
                "account_a_name": self.account_name(l["env_a"], l["account_a"]),
                "account_b_name": self.account_name(l["env_b"], l["account_b"]),
                "created_by_name": names.get(l["created_by"]), "approved_b_name": names.get(l["approved_b_by"]),
                "i_own_a": a_role == "owner", "i_own_b": b_role == "owner",
                "can_approve": l["status"] == "pending" and b_role == "owner",
                "can_end": l["status"] in ("pending", "active") and "owner" in (a_role, b_role)}

    def links_for(self, uid):
        mine = [e["id"] for e in self.my_envs(uid) if e["role"] == "owner"]
        if not mine:
            return []
        marks = ",".join("?" * len(mine))
        rows = self.q(f"SELECT * FROM links WHERE env_a IN ({marks}) OR env_b IN ({marks}) ORDER BY id DESC", mine + mine)
        return [self._link_view(l, uid) for l in rows]

    def _refuse_physical_ends(self, *ends):
        """Refuse a connection with a physical asset at either end: (environment, account) pairs."""
        for env_id, account_id in ends:
            for name in self.store(env_id).physical_assets([account_id]):
                raise ApiError(f"{name} is a physical asset, so it holds no money and can't be connected.")
            self.store(env_id).refuse_details_only([account_id])

    def request_link(self, uid, env_a, account_a, env_b, account_b=None, note=""):
        self.require(uid, env_a, "owner")
        env_a, env_b, account_a = int(env_a), int(env_b), int(account_a)
        if env_a == env_b:
            raise ApiError("Accounts in the same environment can already transfer to each other")
        if not self.q1("SELECT 1 FROM environments WHERE id=?", (env_b,)):
            raise ApiError("No such environment")
        if not self.account_name(env_a, account_a):
            raise ApiError("Choose one of your accounts")
        if account_b:
            # Only someone who can see the other environment may pick its account.
            self.require(uid, env_b, "viewer")
            if not self.account_name(env_b, int(account_b)):
                raise ApiError("No such account in the other environment")
        self._refuse_physical_ends((env_a, account_a), (env_b, account_b))
        if self.q1("SELECT 1 FROM links WHERE status IN ('pending','active') AND ((env_a=? AND account_a=? AND env_b=?) "
                   "OR (env_b=? AND account_b=? AND env_a=?))", (env_a, account_a, env_b, env_a, account_a, env_b)):
            raise ApiError("That account already has a connection (or a request) to that environment")
        lid = self.exec("INSERT INTO links(env_a,account_a,env_b,account_b,status,created_by,created,approved_a_by,note) "
                        "VALUES(?,?,?,?,'pending',?,?,?,?)",
                        (env_a, account_a, env_b, int(account_b) if account_b else None, uid, _now(), uid,
                         (note or "")[:300]))
        return lid

    def approve_link(self, uid, lid, account_b=None):
        l = self.q1("SELECT * FROM links WHERE id=?", (lid,))
        if not l or l["status"] != "pending":
            raise ApiError("That request isn't waiting for approval", 404)
        self.require(uid, l["env_b"], "owner")
        acct = int(account_b or l["account_b"] or 0)
        if not self.account_name(l["env_b"], acct):
            raise ApiError("Choose which of your accounts to connect")
        # (the asking side too: the request may be from before this rule, or its account made one since)
        self._refuse_physical_ends((l["env_b"], acct), (l["env_a"], l["account_a"]))
        self.exec("UPDATE links SET status='active', account_b=?, approved_b_by=?, approved=? WHERE id=?",
                  (acct, uid, _now(), lid))

    def decline_link(self, uid, lid):
        l = self.q1("SELECT * FROM links WHERE id=?", (lid,))
        if not l or l["status"] != "pending":
            raise ApiError("That request isn't waiting", 404)
        if "owner" not in (self.role(uid, l["env_a"]), self.role(uid, l["env_b"])):
            raise ApiError("Only an owner of either side can do that", 403)
        self.exec("UPDATE links SET status='declined', ended_by=?, ended=? WHERE id=?", (uid, _now(), lid))

    def end_link(self, uid, lid):
        """End a connection. Transfers already made stay in both registers, as plain
        entries that are no longer tied together."""
        l = self.q1("SELECT * FROM links WHERE id=?", (lid,))
        if not l or l["status"] not in ("pending", "active"):
            raise ApiError("That connection isn't active", 404)
        if "owner" not in (self.role(uid, l["env_a"]), self.role(uid, l["env_b"])):
            raise ApiError("Only an owner of either side can do that", 403)
        self._end_link_now(uid, lid)

    def _end_link_now(self, uid, lid):
        l = self.q1("SELECT * FROM links WHERE id=?", (lid,))
        for env in (l["env_a"], l["env_b"]):
            st = self.store(env)
            with st.lock:
                # Scheduled transfers through it stop (they can't be recorded any more).
                st.db.execute("UPDATE bills SET active=0 WHERE x_link_id=?", (lid,))
                st.db.commit()
            st = self.store(env)
            # (each side keeps saying where its money went: "Transfer to Card (Personal)")
            oe, oa = (l["env_b"], l["account_b"]) if env == l["env_a"] else (l["env_a"], l["account_a"])
            where = f"{self.account_name(oe, oa) or '?'} ({self.env_name(oe)})"
            with st.lock:
                st.db.execute("UPDATE transactions SET memo = CASE WHEN memo='' THEN ? ELSE memo || ' · ' || ? END, "
                              "gone_transfer = CASE WHEN category_id IS NULL THEN ? ELSE gone_transfer END, "
                              "xlink_id=NULL, xtx_id=NULL WHERE xlink_id=?",
                              ("transfer between environments", "transfer between environments", where, lid))
                st.db.commit()
                st.changed()
        self.exec("UPDATE links SET status='ended', ended_by=?, ended=? WHERE id=?", (uid, _now(), lid))

    def usable_links(self, env_id, account_id):
        """Active connections from this account: where money can go."""
        rows = self.q("SELECT * FROM links WHERE status='active' AND ((env_a=? AND account_a=?) OR (env_b=? AND account_b=?))",
                      (env_id, account_id, env_id, account_id))
        out = []
        for l in rows:
            other_env, other_acct = (l["env_b"], l["account_b"]) if l["env_a"] == env_id else (l["env_a"], l["account_a"])
            cur = self.store(other_env).q1("SELECT currency FROM accounts WHERE id=?", (other_acct,)) or {}
            if self.store(other_env).physical_assets([other_acct]) or other_acct in self.store(other_env).details_only_cards():
                continue   # (it holds no money)
            out.append({"link_id": l["id"], "env_id": other_env, "env_name": self.env_name(other_env), "currency": cur.get("currency"),
                        "account_id": other_acct, "account_name": self.account_name(other_env, other_acct)})
        return out

    # ----- a card paid from an account in another environment ---------------------------
    def owned_link(self, uid, env_a, acct_a, env_b, acct_b, refusal=None):
        """The active connection between two accounts in different environments; made on the
        spot when this person owns both (no request: they would only approve it themselves)."""
        env_a, acct_a, env_b, acct_b = int(env_a), int(acct_a), int(env_b), int(acct_b)
        self.store(env_a).refuse_physical([acct_a])   # (before a connection is made for it)
        self.store(env_b).refuse_physical([acct_b])
        l = self.q1("SELECT id FROM links WHERE status='active' AND ((env_a=? AND account_a=? AND env_b=? AND account_b=?) "
                    "OR (env_a=? AND account_a=? AND env_b=? AND account_b=?))",
                    (env_a, acct_a, env_b, acct_b, env_b, acct_b, env_a, acct_a))
        if l:
            return l["id"]
        if env_a == env_b:
            raise ApiError("Both accounts are in the same environment")
        for e in (env_a, env_b):
            if self.role(uid, e) != "owner":
                raise ApiError(refusal or "A card can be paid from another environment's account when you own both environments", 403)
        if not self.account_name(env_a, acct_a) or not self.account_name(env_b, acct_b):
            raise ApiError("Choose one of your accounts")
        return self.exec("INSERT INTO links(env_a,account_a,env_b,account_b,status,created_by,created,approved_a_by,"
                         "approved_b_by,approved,note) VALUES(?,?,?,?,'active',?,?,?,?,?,?)",
                         (env_a, acct_a, env_b, acct_b, uid, _now(), uid, uid, _now(),
                          "made for a transfer" if refusal else "made for a card payment"))

    # ----- transfers between environments: who may use which account, and change which transfer --------
    TRANSFER_REFUSAL = ("These two accounts aren't connected. An owner of both environments can transfer between them, "
                        "or connect them in Settings")
    CROSS_WHY = {"access": "This transfer can't be changed or deleted here: its other account isn't yours to change",
                 "view": "This transfer's other account isn't in the current view. Switch the view to All to change "
                         "or delete it"}

    def require_account(self, uid, env_id, account_id):
        """An account picked for a scheduled item or a transfer: real, and in an environment this
        person may change (one they can only look at is refused, saying so)."""
        role = self.role(uid, env_id)
        if not role:
            raise ApiError("You don't have access to that environment", 403)
        name = self.account_name(env_id, account_id)
        if not name:
            raise ApiError("Choose one of your accounts")
        if ROLES[role] < ROLES["editor"]:
            raise ApiError(f"You can look at {name} but not use it here: you can only view {self.env_name(env_id)}", 403)

    def transfer_link(self, uid, env_a, acct_a, env_b, acct_b):
        """The connection a transfer between two environments goes through: the one there is, or
        one made on the spot when this person owns both."""
        self.require_account(uid, env_a, acct_a)
        self.require_account(uid, env_b, acct_b)
        return self.owned_link(uid, env_a, acct_a, env_b, acct_b, self.TRANSFER_REFUSAL)

    def cross_block(self, uid, lid, view=None):
        """Why this person can't change or delete a transfer made through this connection: "access"
        (one of its accounts isn't theirs to change), "view" (one of them isn't in the current
        view), or None. `view`: (environments, accounts shared with them directly) in view, or None
        when the request doesn't say (the API). Looking at it, and recording a due one, are never
        blocked by this."""
        l = self.q1("SELECT * FROM links WHERE id=?", (lid,))
        if not l:
            return None
        ends = [(l["env_a"], l["account_a"]), (l["env_b"], l["account_b"])]
        mine = self.tracker_scope(uid)   # (what this person may change: whole environments, accounts shared with entering)
        if any(e not in mine or (mine[e] is not None and a not in mine[e]) for e, a in ends):
            return "access"
        if view is None:
            return None
        envs, shares = view
        for e, a in ends:
            if e in envs:
                continue
            if not any(s["id"] in shares if s["target_user_id"] == uid else s["env_b"] in envs for s in self.q(
                    "SELECT id, env_b, target_user_id FROM shares WHERE status='active' AND env_a=? AND account_a=?", (e, a))):
                return "view"
        return None

    def mark_cross(self, uid, env_id, rows, view=None):
        """Entries and scheduled items that are transfers with another environment say which account
        is at the other end, and why they can't be changed from here, if they can't."""
        ends, why = {}, {}
        for r in rows:
            lid = r.get("xlink_id") or r.get("x_link_id")
            if not lid:
                continue
            key = (lid, r["account_id"])
            if key not in ends:
                ends[key] = None
                l = self.q1("SELECT * FROM links WHERE id=?", (lid,))
                if l:
                    oe, oa = (l["env_b"], l["account_b"]) if (l["env_a"], l["account_a"]) == (env_id, r["account_id"]) \
                        else (l["env_a"], l["account_a"])
                    a = self.store(oe).q1("SELECT name, currency FROM accounts WHERE id=?", (oa,)) or {}
                    ends[key] = {"x_env_id": oe, "x_env_name": self.env_name(oe), "x_account_id": oa,
                                 "x_account_name": a.get("name"), "x_currency": a.get("currency")}
            if lid not in why:
                why[lid] = self.cross_block(uid, lid, view)
            if ends[key]:
                r.update(ends[key], x_block=why[lid])
                if r.get("xtx_id"):   # (what the other side moves: not the same figure between two currencies)
                    o = self.store(r["x_env_id"]).q1("SELECT amount FROM transactions WHERE id=?", (r["xtx_id"],))
                    r["x_amount"] = o["amount"] if o else None
        return rows

    @contextlib.contextmanager
    def together(self, *envs):
        """One change to several money files: all of it, or (when anything is refused) none. Always
        taken in the same order, so two of these at once can't wait for each other."""
        with contextlib.ExitStack() as stack:
            for e in sorted(set(envs)):
                stack.enter_context(self.store(e).atomic())
            yield

    # ----- scheduled items: the account picks the environment --------------------------------------------
    # A bill is kept in the environment of the account it's paid from, a deposit in that of the account
    # receiving it, a transfer in that of its "from" account; changing that account to one in another
    # environment moves the item there. A transfer between two environments is two halves (see x_pair).
    def other_half(self, env_id, bill):
        """(environment, row) of a scheduled transfer's other half, or None when it has none."""
        if not bill or not bill.get("x_pair"):
            return None
        l = self.q1("SELECT * FROM links WHERE id=?", (bill["x_link_id"],))
        if not l:
            return None
        env = l["env_b"] if l["env_a"] == env_id else l["env_a"]
        try:
            row = self.store(env).q1("SELECT * FROM bills WHERE x_pair=?", (bill["x_pair"],))
        except ApiError:
            return None
        return (env, row) if row else None

    def same_ends(self, lid, one, two):
        l = self.q1("SELECT * FROM links WHERE id=? AND status='active'", (lid,))
        return bool(l) and {(l["env_a"], l["account_a"]), (l["env_b"], l["account_b"])} == {one, two}

    def _write_half(self, env_id, bid, to_env, to_acct, to_bid=None):
        """Write the other half of a scheduled transfer from the half saved in env_id: the same
        dates, name and memo, the amount that moves at that end."""
        st, ost = self.store(env_id), self.store(to_env)
        b = st.q1("SELECT * FROM bills WHERE id=?", (bid,))
        two = b["received"] and st.account(b["account_id"])["currency"] != ost.account(to_acct)["currency"]
        money = lambda c: f"{c / 100:.2f}" if c else ""
        there = ost.save_bill({
            "kind": "transfer", "payee": b["payee"], "memo": b["memo"], "account_id": to_acct,
            "amount": money(b["received"] if two else b["amount"]), "received": money(b["amount"]) if two else "",
            "amount_mode": b["amount_mode"], "average_count": b["average_count"], "frequency": b["frequency"],
            "next_date": b["next_date"], "last_day": b["anchor_day"] == 31, "auto": b["auto"], "auto_enter": b["auto_enter"], "x_link_id": b["x_link_id"],
            "x_dir": "in" if b["x_dir"] == "out" else "out", "x_pair": b["x_pair"],
            "x_label": f"{self.account_name(env_id, b['account_id']) or '?'} ({self.env_name(env_id)})"}, to_bid)
        ost.db.execute("UPDATE bills SET active=? WHERE id=?", (b["active"], there))
        return there

    def _copy_bill_history(self, env_id, bill, to_env, to_bid):
        """What was recorded for a scheduled item, for its place in another environment (so an average
        keeps its past). Not between accounts in two currencies: the figures aren't comparable."""
        st, ost = self.store(env_id), self.store(to_env)
        new = ost.q1("SELECT account_id FROM bills WHERE id=?", (to_bid,))
        # (one that only reminds is in its environment's main currency)
        cur = lambda s, b: s.account(b["account_id"])["currency"] if b["account_id"] else s.money_settings()["home"]   # noqa: E731
        if cur(st, bill) != cur(ost, new):
            return
        for h in st.q("SELECT * FROM bill_history WHERE bill_id=? ORDER BY id", (bill["id"],)):
            t = st.q1("SELECT xtx_id FROM transactions WHERE id=? AND xlink_id=?",
                      (h["transaction_id"], bill.get("x_link_id") or 0))
            tid = t["xtx_id"] if t and ost.q1("SELECT 1 FROM transactions WHERE id=? AND xlink_id=?",
                                              (t["xtx_id"], bill["x_link_id"])) else None
            ost.db.execute("INSERT INTO bill_history(bill_id,date,amount,transaction_id,occurrence,by_hand) VALUES(?,?,?,?,?,?)",
                           (to_bid, h["date"], h["amount"], tid, h["occurrence"] or h["date"], h["by_hand"]))

    def save_scheduled(self, uid, env_id, b, bid=None):
        """Save a scheduled item where its account says it belongs: {"id", "env_id"}. The screens send
        account_env_id (and to_env_id for a transfer) with the accounts; without them the accounts
        are in this environment, and a transfer with another one names its connection
        (x_link_id, x_dir) or, when changed, keeps the one it has."""
        b = dict(b)
        st = self.store(env_id)
        old = st.q1("SELECT * FROM bills WHERE id=?", (bid,)) if bid else None
        if bid and not old:
            raise ApiError("No such scheduled item", 404)
        placed = bool(b.get("account_env_id"))
        kind = b.get("kind") or "bill"
        # The details-only card a bill pays: the one named (card_env_id: its environment), else the one it had.
        b.pop("x_card", None)
        card_env, pays = int(b.pop("card_env_id", 0) or env_id), int(b.get("card_account_id") or 0)
        had = None
        if old and old["kind"] == "bill" and (old["card_account_id"] or old["x_card"]):
            had = (env_id, old["card_account_id"]) if old["card_account_id"] else tuple(int(x) for x in old["x_card"].split(":"))
        if "card_account_id" not in b and had:
            card_env, pays = had
        env_from, acct_from = int(b.pop("account_env_id", 0) or env_id), int(b.get("account_id") or 0)
        env_to, acct_to = int(b.pop("to_env_id", 0) or env_from), int(b.get("to_account_id") or 0)
        lid = None
        keeps = old and old.get("x_link_id") and not acct_to and int(b.get("x_link_id") or 0) in (0, old["x_link_id"])
        if not placed and (keeps or b.get("x_link_id")):
            src = old if keeps else b
            lid, way, acct = int(src["x_link_id"]), src.get("x_dir"), int(src.get("account_id") or 0)
            if way not in ("in", "out"):
                raise ApiError("Say which way the money goes")
            other = self.link_other_side(lid, env_id, acct)
            (env_from, acct_from), (env_to, acct_to) = \
                ((env_id, acct), other) if way == "out" else (other, (env_id, acct))
            if way == "in" and b.get("received") not in (None, ""):   # (typed from the receiving side)
                b["amount"], b["received"] = b["received"], b.get("amount")
            kind = "transfer"
        elif placed and old and old.get("x_link_id") and kind == "transfer" and self.same_ends(
                old["x_link_id"], (env_from, acct_from), (env_to, acct_to)):
            lid = old["x_link_id"]   # (its two accounts as they were, or the other way round)
        elif placed:
            for e, a in [(env_from, acct_from)] + ([(env_to, acct_to)] if kind == "transfer" else []):
                if a:
                    self.require_account(uid, e, a)
        cross = kind == "transfer" and env_to != env_from
        if cross and not acct_to:
            raise ApiError("A transfer needs a different 'to' account")
        if cross and not lid:
            lid = self.transfer_link(uid, env_from, acct_from, env_to, acct_to)
        if kind == "bill" and pays:
            if (card_env, pays) != had:
                self.require_account(uid, card_env, pays)
                if pays not in self.store(card_env).details_only_cards():
                    raise ApiError("Choose a card kept as details only. A card with a register is paid with a transfer into it",
                                   field="card_account_id")
            if (card_env, pays) == (env_from, acct_from):
                raise ApiError("A card can't be paid from itself", field="card_account_id")
            b.update({"card_account_id": pays} if card_env == env_from else {"card_account_id": None, "x_card": f"{card_env}:{pays}"})
        halves = {env_id: old} if old else {}
        there = self.other_half(env_id, old)
        if there:
            halves[there[0]] = there[1]
        fst = self.store(env_from)
        if kind != "transfer" and b.get("category_id") and not fst.q1("SELECT 1 FROM categories WHERE id=?", (b["category_id"],)):
            raise ApiError("That category doesn't exist", field="category_id")
        if old and env_from not in halves:   # (moving to another environment: what wasn't sent goes with it)
            for k in ("auto", "auto_enter", "paycheck", "pay_url", "received"):
                if k not in b and old.get(k) is not None:
                    b[k] = f"{old[k] / 100:.2f}" if k == "received" else old[k]
            if kind == "deposit" and "splits" not in b and st.q1("SELECT 1 FROM bills WHERE split_of=?", (bid,)):
                raise ApiError("Choose the other account for each amount", field="split_0_account")
        for k in ("x_link_id", "x_dir", "x_label", "x_pair", "x_account_id"):
            b.pop(k, None)
        b.update(kind=kind, account_id=acct_from, to_account_id=None if cross else (acct_to or None))
        want = [env_from] + ([env_to] if cross else [])
        with self.together(*want, *halves):
            if cross:
                if fst.account(acct_from)["currency"] == self.store(env_to).account(acct_to)["currency"]:
                    b["received"] = ""
                b.update(x_link_id=lid, x_dir="out", x_pair=(old or {}).get("x_pair") or uuid.uuid4().hex,
                         x_label=f"{self.account_name(env_to, acct_to)} ({self.env_name(env_to)})")
            ids = {env_from: fst.save_bill(b, (halves.get(env_from) or {}).get("id"))}
            if cross:
                ids[env_to] = self._write_half(env_from, ids[env_from], env_to, acct_to, (halves.get(env_to) or {}).get("id"))
            for e in want:
                if old and e not in halves:
                    self._copy_bill_history(env_id, old, e, ids[e])
            if kind == "bill" and pays and had == (card_env, pays) and old["card_auto"]:
                fst.db.execute("UPDATE bills SET card_auto=1 WHERE id=?", (ids[env_from],))
                if ROLES.get(self.role(uid, card_env), 0) >= ROLES["editor"]:   # (never someone else's card's details)
                    self._card_setup_follows(env_from, ids[env_from], card_env, pays)
            for e, row in halves.items():
                if e not in want:
                    self.store(e).delete_bill(row["id"])
        at = env_id if env_id in ids else env_from
        return {"id": ids[at], "env_id": at}

    def _card_setup_follows(self, env_id, bid, card_env, card_id):
        """A details-only card's own payment was changed as the plain bill it is for now: what its details
        keep for when it's tracked again follows (as for a tracked card, see _save_card_payment)."""
        b = self.store(env_id).q1("SELECT * FROM bills WHERE id=?", (bid,))
        det = self.store(card_env).account(card_id)["details"]
        terms = {"pay_amount": b["amount"], "due_day": b["anchor_day"],
                 "pay_mode": "fixed" if b["amount_mode"] == "fixed" else ("full" if det.get("pay_mode") == "full" else "varies")}
        if b["account_id"] and b["account_id"] not in self.store(env_id).details_only_cards():
            terms["pay_from_account_id"] = b["account_id"]
            if env_id != card_env:
                terms["pay_from_env_id"] = env_id
        self.store(card_env).set_details(card_id, terms, remove=() if "pay_from_env_id" in terms or "pay_from_account_id" not in terms
                                         else ("pay_from_env_id",))

    def keep_halves(self, env_id, bid):
        """After one half was changed on its own (through a shared account): the other follows."""
        b = self.store(env_id).q1("SELECT * FROM bills WHERE id=?", (bid,))
        there = self.other_half(env_id, b)
        if there:
            with self.together(there[0]):
                self._write_half(env_id, bid, there[0], there[1]["account_id"], there[1]["id"])

    def both_halves(self, env_id, bid, fn):
        """Do the same thing (delete, skip, mark automatic) to a scheduled item and, for a transfer
        between environments, its other half."""
        there = self.other_half(env_id, self.store(env_id).q1("SELECT * FROM bills WHERE id=?", (bid,)))
        with self.together(env_id, *([there[0]] if there else [])):
            out = fn(self.store(env_id), bid)
            if there:
                fn(self.store(there[0]), there[1]["id"])
        return out

    def drop_other_half(self, env_id, bill):
        """This half stands alone from now on (a card's details keep the payment)."""
        there = self.other_half(env_id, bill)
        if there:
            self.store(there[0]).delete_bill(there[1]["id"])
        self.store(env_id).db.execute("UPDATE bills SET x_pair=NULL WHERE id=?", (bill["id"],))

    @staticmethod
    def one_per_transfer(rows, when="date"):
        """Several environments together: a transfer between two of them, there with both halves, is
        one item, the side the money leaves."""
        outs = {(r["x_pair"], r.get(when)) for r in rows if r.get("x_pair") and r.get("x_dir") == "out"}
        return [r for r in rows if not (r.get("x_pair") and r.get("x_dir") == "in" and (r["x_pair"], r.get(when)) in outs)]

    def set_card_payment(self, uid, pay_env, pay_acct, card_env, card_id, card_name, det):
        """A card's scheduled payment from an account in another environment: kept in the
        environment the money leaves, as a transfer through their connection (one per card)."""
        lid = self.owned_link(uid, pay_env, pay_acct, card_env, card_id)
        st = self.store(pay_env)
        key = f"{int(card_env)}:{int(card_id)}"
        day = int(det["due_day"])
        mode = "fixed" if det.get("pay_mode") == "fixed" else "average"
        label = f"{card_name} ({self.env_name(card_env)})"
        with st.lock:
            b = st.q1("SELECT * FROM bills WHERE x_card=? ORDER BY active DESC, id DESC", (key,))
            vals = (f"{card_name} payment", int(pay_acct), det.get("pay_amount") or 0, mode, day)
            if b:
                nd = b["next_date"] if b["active"] and b["anchor_day"] == day else st._next_due(day).isoformat()
                st.db.execute("UPDATE bills SET kind='transfer', payee=?, account_id=?, to_account_id=NULL, card_account_id=NULL, "
                              "amount=?, amount_mode=?, anchor_day=?, next_date=?, frequency='Monthly', x_link_id=?, "
                              "x_dir='out', x_label=?, active=1 WHERE id=?", vals + (nd, lid, label, b["id"]))
            else:
                st.db.execute("INSERT INTO bills(kind,payee,account_id,amount,amount_mode,anchor_day,next_date,frequency,"
                              "x_link_id,x_dir,x_label,x_card,memo) VALUES('transfer',?,?,?,?,?,?,'Monthly',?,'out',?,?,'')",
                              vals + (st._next_due(day).isoformat(), lid, label, key))
            st.db.commit()
            st.changed()
        return lid

    # A card kept as details only: what pays it from another environment (Mike's ruling, 2026-12-29) is
    # treated as what pays it from here. The same item becomes a plain bill where it is (x_card says
    # which card it pays), and a transfer between the environments again once the card is tracked.
    def _paying_from_elsewhere(self, env_id, aid):
        """[(environment, bill)]: the active bills in other environments that pay this details-only card."""
        out = []
        for e in self.q("SELECT id FROM environments WHERE id<>? ORDER BY id", (int(env_id),)):
            out += [(e["id"], b) for b in self.store(e["id"]).q(
                "SELECT * FROM bills WHERE x_card=? AND kind='bill' AND active=1 ORDER BY id", (f"{int(env_id)}:{int(aid)}",))]
        return out

    def _transfers_from_elsewhere(self, env_id, aid):
        """[(environment, bill, its half here)] for the scheduled transfers into this card from accounts in
        other environments; refused, naming them, when one can't become a bill there."""
        out, stuck = [], []
        st = self.store(env_id)
        halves = {b["id"]: b for b in st.q("SELECT * FROM bills WHERE active=1 AND account_id=? AND x_link_id IS NOT NULL", (aid,))}
        for l in self.q("SELECT * FROM links WHERE status='active' AND ((env_a=? AND account_a=?) OR (env_b=? AND account_b=?))",
                        (env_id, aid, env_id, aid)):
            other = l["env_b"] if (l["env_a"], l["account_a"]) == (env_id, aid) else l["env_a"]
            for b in self.store(other).q("SELECT * FROM bills WHERE active=1 AND x_link_id=?", (l["id"],)):
                here = (self.other_half(other, b) or (None, None))[1]
                if (b["x_dir"] or "out") != "out":
                    stuck.append(b["payee"] or "Transfer")
                    continue
                if here:
                    halves.pop(here["id"], None)
                out.append((other, b, here))
        stuck += [b["payee"] or "Transfer" for b in halves.values()]
        if stuck:
            raise ApiError(Store.stuck_message(stuck), field="card_mode")
        return out

    def card_to_details(self, uid, env_id, aid, transfers):
        """What pays the card from other environments becomes plain bills there (see above)."""
        for env, b, here in transfers:
            if ROLES.get(self.role(uid, env), 0) < ROLES["editor"]:
                raise ApiError(f"{b['payee'] or 'A transfer'} pays this card from an environment you can't change", 403,
                               field="card_mode")
            st = self.store(env)
            st.db.execute("UPDATE bills SET kind='bill', card_auto=(x_card IS NOT NULL), x_card=?, x_link_id=NULL, x_dir=NULL, "
                          "x_label=NULL WHERE id=?", (f"{int(env_id)}:{int(aid)}", b["id"]))
            st.changed()
            if here:   # (its half here waits, stopped, for the card to be tracked again)
                self.store(env_id).db.execute("UPDATE bills SET active=0 WHERE id=?", (here["id"],))

    def card_to_tracked(self, uid, env_id, aid, names, det):
        """The other way: transfers into the card again, the same items. The one the card's details keep
        is left to set_card_payment (or stops, when they no longer pay it from there)."""
        cst = self.store(env_id)
        label = f"{self.account_name(env_id, aid)} ({self.env_name(env_id)})"
        paying = self._paying_from_elsewhere(env_id, aid)
        there = int(det.get("pay_from_env_id") or 0) if det.get("auto_pay") else 0
        if there and not any(e == there and b["card_auto"] for e, b in paying):
            b = next((b for e, b in paying if e == there and b["payee"] in [f"{n} payment" for n in names]), None)
            if b:
                b["card_auto"] = 1
        for env, b in paying:
            st = self.store(env)
            if b["card_auto"]:
                st.db.execute("UPDATE bills SET kind='transfer', card_auto=0, category_id=NULL, active=? WHERE id=?",
                              (int(env == there), b["id"]))
            elif not b["account_id"]:   # (its account is gone: a reminder of its own from now on)
                st.db.execute("UPDATE bills SET x_card=NULL, x_pair=NULL WHERE id=?", (b["id"],))
            else:
                lid = self.transfer_link(uid, env, b["account_id"], env_id, aid)
                st.db.execute("UPDATE bills SET kind='transfer', category_id=NULL, x_card=NULL, x_link_id=?, x_dir='out', x_label=?, "
                              "x_pair=? WHERE id=?", (lid, label, b["x_pair"] or uuid.uuid4().hex, b["id"]))
                pair = st.q1("SELECT x_pair FROM bills WHERE id=?", (b["id"],))["x_pair"]
                half = cst.q1("SELECT id FROM bills WHERE x_pair=? AND account_id=?", (pair, aid))
                self._write_half(env, b["id"], env_id, aid, half and half["id"])
            st.changed()

    def stop_card_payment_everywhere(self, env_id, aid):
        for env in {e for e, _ in self._paying_from_elsewhere(env_id, aid)}:
            self.stop_card_payment(env, env_id, aid)

    def forget_details_card(self, env_id, aid):
        """Before a details-only card is deleted: the bills paying it from other environments stay there,
        no longer pointing at it."""
        for env, b in self._paying_from_elsewhere(env_id, aid):
            st = self.store(env)
            with st.lock:
                st.db.execute("UPDATE bills SET x_card=NULL, x_pair=NULL, card_auto=0 WHERE id=?", (b["id"],))
                st.db.commit()
                st.changed()

    def refresh_link_labels(self, env_id, account_id=None):
        """Scheduled transfers with another environment name the account at the far end
        ("Visa (Personal)"): after a rename (of that account, or of its environment) they say
        the new name."""
        for l in self.q("SELECT * FROM links WHERE status='active' AND (env_a=? OR env_b=?)", (env_id, env_id)):
            for here, acct, there in ((l["env_a"], l["account_a"], l["env_b"]), (l["env_b"], l["account_b"], l["env_a"])):
                if here != env_id or (account_id and acct != account_id) or not acct:
                    continue
                label = f"{self.account_name(here, acct) or '?'} ({self.env_name(here)})"
                st = self.store(there)
                with st.lock:
                    st.db.execute("UPDATE bills SET x_label=? WHERE x_link_id=?", (label, l["id"]))
                    st.db.commit()

    def card_orphans(self, card_env, card_id, names):
        """Scheduled payments into a card that its details no longer keep (left behind when the
        card or its paying account moved between environments): [(environment, bill)], found
        by the name the card gave them ("<card> payment")."""
        payees = [f"{n} payment" for n in names if n]
        out = []
        st = self.store(card_env)
        for b in st.q("SELECT * FROM bills WHERE active=1 AND kind='transfer' AND to_account_id=? "
                      "AND card_account_id IS NULL AND x_link_id IS NULL", (card_id,)):
            if b["payee"] in payees:
                out.append((card_env, b))
        for l in self.q("SELECT * FROM links WHERE status='active' AND ((env_a=? AND account_a=?) OR (env_b=? AND account_b=?))",
                        (card_env, card_id, card_env, card_id)):
            other = l["env_b"] if (l["env_a"], l["account_a"]) == (card_env, card_id) else l["env_a"]
            for b in self.store(other).q("SELECT * FROM bills WHERE active=1 AND x_link_id=? AND x_card IS NULL "
                                         "AND COALESCE(x_dir,'out')='out'", (l["id"],)):
                if b["payee"] in payees:
                    out.append((other, b))
        return out

    def adopt_card_payment(self, card_env, card_id, names, pay_env):
        """Before a card's details are saved: one payment left behind in the environment it's
        now paid from becomes the card's own again (no second one is made); the others stop."""
        key = f"{int(card_env)}:{int(card_id)}"
        pst = self.store(pay_env)
        if pay_env == card_env:
            managed = pst.q1("SELECT 1 FROM bills WHERE card_account_id=? AND active=1", (card_id,))
        else:
            managed = pst.q1("SELECT 1 FROM bills WHERE x_card=? AND active=1", (key,))
        taken = False
        for env, b in self.card_orphans(card_env, card_id, names):
            st = self.store(env)
            with st.lock:
                if b.get("x_pair"):
                    self.drop_other_half(env, b)
                if env == pay_env and not managed and not taken:
                    if env == card_env:
                        st.db.execute("UPDATE bills SET card_account_id=? WHERE id=?", (card_id, b["id"]))
                    else:
                        st.db.execute("UPDATE bills SET x_card=? WHERE id=?", (key, b["id"]))
                    taken = True
                else:
                    st.db.execute("UPDATE bills SET active=0 WHERE id=?", (b["id"],))
                st.db.commit()
                st.changed()
        return taken

    def stop_card_payment(self, pay_env, card_env, card_id):
        """The card is no longer paid from that environment: its scheduled payment there stops."""
        try:
            st = self.store(int(pay_env))
        except ApiError:
            return
        with st.lock:
            st.db.execute("UPDATE bills SET active=0 WHERE x_card=?", (f"{int(card_env)}:{int(card_id)}",))
            st.db.commit()
            st.changed()

    def mark_card_payments(self, env_id, rows):
        """Scheduled transfers out to another environment's account: when that account is a
        card, it's a card payment (however it was scheduled, through the card's details or as a
        plain transfer) and links to the card's own website."""
        from .store import Store, site_of
        links, cards = {}, {}
        for r in rows:
            if r.get("x_card") and r["kind"] == "bill":   # (a plain bill paying a details-only card over there)
                ce, cid = (int(x) for x in r["x_card"].split(":"))
                try:
                    a = self.store(ce).q1("SELECT name, details FROM accounts WHERE id=?", (cid,))
                except ApiError:
                    a = None
                if a:
                    r.update(to_card=True, to_account_name=f"{a['name']} ({self.env_name(ce)})",
                             pay_url=r.get("pay_url") or site_of(a["details"]))
            lid = r.get("x_link_id")
            if lid and r.get("x_dir") == "in":
                # (the arriving half of a payment into a card here: its statement can go in with it)
                a = next((x for x in self.store(env_id).accounts() if x["id"] == r["account_id"]), None)
                if a and a["type"] in Store.CARD_TYPES:
                    more = dict(Store.card_statement_fields(a), to_card=True, pay_url=site_of(a["details"]))
                    r.update({k: v for k, v in more.items() if not r.get(k)})
            if not lid or (r.get("x_dir") or "out") != "out":
                continue
            if lid not in links:
                l = self.q1("SELECT * FROM links WHERE id=?", (lid,))
                links[lid] = None
                if l:
                    end = (l["env_b"], l["account_b"]) if l["env_a"] == env_id else (l["env_a"], l["account_a"])
                    if end not in cards:
                        try:
                            a = self.store(end[0]).q1("SELECT type, details FROM accounts WHERE id=?", (end[1],))
                        except ApiError:
                            a = None
                        if a and a["type"] in Store.CARD_TYPES:
                            # (and what a payment into it carries: how the card is kept, what it
                            # owes, its last statement, read in the card's own environment)
                            acc = next((x for x in self.store(end[0]).accounts() if x["id"] == end[1]), None)
                            cards[end] = (site_of(a["details"]), Store.card_statement_fields(acc) if acc else {})
                        else:
                            cards[end] = None
                    links[lid] = cards[end]
            if links[lid] is not None:
                site, fields = links[lid]
                r["to_card"] = True
                r["pay_url"] = r.get("pay_url") or site
                for k, v in fields.items():
                    if r.get(k) is None:
                        r[k] = v
        return rows

    def related_bills(self, uid, env_id, days=31):
        """Scheduled items kept in another environment this person belongs to that move money
        to or from an account here through a connection (a card here paid from Household's
        checking): (bills, upcoming), each saying which environment it lives in."""
        bills, upcoming = [], []
        for l in self.q("SELECT * FROM links WHERE status='active' AND (env_a=? OR env_b=?)", (env_id, env_id)):
            other = l["env_b"] if l["env_a"] == env_id else l["env_a"]
            if other == env_id or not self.role(uid, other):
                continue
            st = self.store(other)
            tag = {"id": other, "name": self.env_name(other)}
            # (one kept as two halves has its own half here already)
            here, there = ((l["account_a"], l["account_b"]) if l["env_a"] == env_id else (l["account_b"], l["account_a"]))
            mine = lambda b: (b.get("x_link_id") == l["id"] and not self.other_half(other, b)) or (   # noqa: B023,E731
                # (a details-only card here, paid from there by a plain bill)
                b["kind"] == "bill" and b.get("x_card") == f"{env_id}:{here}" and b["account_id"] == there)   # noqa: B023
            bills += self.mark_card_payments(other, [dict(b, from_env=tag) for b in st.bills() if mine(b)])
            upcoming += self.mark_card_payments(other, [dict(u, from_env=tag) for u in st.upcoming(days) if mine(u)])
        return bills, upcoming

    def clear_ended(self, uid):
        """Remove connections and shares that ended or were declined, from the lists of this
        person: those where they own either side (or, for a share, are the person it was
        offered to). Nothing else changes: entries made through them already stand on their own."""
        mine = {e["id"] for e in self.my_envs(uid) if e["role"] == "owner"}
        links = [l["id"] for l in self.q("SELECT id, env_a, env_b FROM links WHERE status IN ('ended','declined')")
                 if l["env_a"] in mine or l["env_b"] in mine]
        shares = [s["id"] for s in self.q("SELECT * FROM shares WHERE status IN ('ended','declined')")
                  if self._share_party(uid, s)]
        with self.lock:
            for table, ids in (("links", links), ("shares", shares)):
                if ids:
                    self.db.execute(f"DELETE FROM {table} WHERE id IN ({','.join('?' * len(ids))})", ids)
            self.db.commit()
            self.changed()
        return {"connections": len(links), "shares": len(shares)}

    def link_other_side(self, lid, env_id, account_id):
        l = self.q1("SELECT * FROM links WHERE id=? AND status='active'", (lid,))
        if not l:
            raise ApiError("That connection isn't active")
        if (l["env_a"], l["account_a"]) == (env_id, account_id):
            return l["env_b"], l["account_b"]
        if (l["env_b"], l["account_b"]) == (env_id, account_id):
            return l["env_a"], l["account_a"]
        raise ApiError("That connection doesn't belong to this account")

    # ----- accounts shared into another environment ------------------------------------
    # The account stays in its own environment (one register, one balance); the other
    # environment's members see it in their account list and can open its register:
    # read-only, or entering transactions too when shared with "edit" and they are
    # editors there. Asked for by an owner of the account's environment, approved by an
    # owner of the receiving one; either can end it.

    def people(self):
        """Names to pick from when sharing (no environments or money)."""
        return self.q("SELECT id, username, display_name FROM users ORDER BY display_name COLLATE NOCASE")

    def request_share(self, uid, env_a, account_a, to_user, access="view", note="", include_bills=False):
        """Offer one of your accounts to a person; they choose which of their
        environments it appears in when they accept."""
        env_a, account_a = int(env_a), int(account_a)
        self.require(uid, env_a, "owner")
        if access not in ("view", "edit"):
            raise ApiError("Access must be view or edit")
        target = self.q1("SELECT id FROM users WHERE id=? OR username=?", (to_user if str(to_user).isdigit() else -1,
                                                                          str(to_user or "")))
        if not target:
            raise ApiError("Choose the person to share it with")
        if not self.account_name(env_a, account_a):
            raise ApiError("Choose one of your accounts")
        self.store(env_a).refuse_details_only([account_a])   # (there's no register to share)
        if self.q1("SELECT 1 FROM shares WHERE env_a=? AND account_a=? AND target_user_id=? AND status='pending'",
                   (env_a, account_a, target["id"])):
            raise ApiError("That person already has this offer waiting")
        return self.exec("INSERT INTO shares(env_a,account_a,env_b,target_user_id,access,include_bills,status,"
                         "created_by,created,note) VALUES(?,?,0,?,?,?,'pending',?,?,?)",
                         (env_a, account_a, target["id"], access, int(bool(include_bills)), uid, _now(),
                          (note or "")[:300]))

    def approve_share(self, uid, sid, env_b=None):
        """The person it was offered to accepts, into an environment they own."""
        s = self.q1("SELECT * FROM shares WHERE id=?", (sid,))
        if not s or s["status"] != "pending":
            raise ApiError("That offer isn't waiting", 404)
        if s["target_user_id"]:
            if s["target_user_id"] != uid:
                raise ApiError("This was offered to someone else", 403)
            env_b = int(env_b or 0)
        else:  # older requests addressed to an environment
            env_b = s["env_b"]
        if not env_b:
            raise ApiError("Choose the environment it should appear in")
        self.require(uid, env_b, "owner")
        if env_b == s["env_a"]:
            raise ApiError("It already lives in that environment; choose another one")
        if self.q1("SELECT 1 FROM shares WHERE env_a=? AND account_a=? AND env_b=? AND status='active'",
                   (s["env_a"], s["account_a"], env_b)):
            raise ApiError("That account already appears in that environment")
        self.exec("UPDATE shares SET status='active', env_b=?, approved_by=?, approved=? WHERE id=?",
                  (env_b, uid, _now(), sid))

    def ensure_share_link(self, uid, sid, other_account, env_b=None):
        """A share with entering allowed lets its receiver move money between the shared
        account and accounts in the environment it appears in. The share is the
        owner's sign-off, so the connection is made (or reused) here."""
        s = self.q1("SELECT * FROM shares WHERE id=? AND status='active'", (sid,))
        if not s:
            raise ApiError("That account isn't shared any more", 403)
        if env_b is not None and s["env_b"] != env_b:
            raise ApiError("That shared account isn't in this environment", 403)
        if s["access"] != "edit":
            raise ApiError("That account is shared to view only", 403)
        self.require(uid, s["env_b"], "editor")
        other_account = int(other_account)
        if not self.account_name(s["env_b"], other_account):
            raise ApiError("Choose one of the accounts in your environment")
        self.store(s["env_a"]).refuse_physical([s["account_a"]])
        self.store(s["env_b"]).refuse_physical([other_account])
        l = self.q1("SELECT id FROM links WHERE status='active' AND ((env_a=? AND account_a=? AND env_b=? AND account_b=?) "
                    "OR (env_a=? AND account_a=? AND env_b=? AND account_b=?))",
                    (s["env_a"], s["account_a"], s["env_b"], other_account,
                     s["env_b"], other_account, s["env_a"], s["account_a"]))
        if l:
            return l["id"]
        return self.exec("INSERT INTO links(env_a,account_a,env_b,account_b,status,created_by,created,approved_a_by,"
                         "approved_b_by,approved,note) VALUES(?,?,?,?,'active',?,?,?,?,?,?)",
                         (s["env_a"], s["account_a"], s["env_b"], other_account, uid, _now(), s["created_by"], uid,
                          _now(), f"via-share:{sid}"))

    def share_link_label(self, lid, env_id, account_id):
        """'Her Checking (Personal)' for the far side of a connection, seen from env_id."""
        oe, oa = self.link_other_side(lid, env_id, account_id)
        return f"{self.account_name(oe, oa)} ({self.env_name(oe)})", oe, oa

    def _share_party(self, uid, s):
        """Owner of the account's environment, the person it was offered to, or an
        owner of the environment it appears in."""
        return self.role(uid, s["env_a"]) == "owner" or s["target_user_id"] == uid or \
            (s["env_b"] and self.role(uid, s["env_b"]) == "owner")

    def decline_share(self, uid, sid):
        s = self.q1("SELECT * FROM shares WHERE id=?", (sid,))
        if not s or s["status"] != "pending":
            raise ApiError("That offer isn't waiting", 404)
        if not self._share_party(uid, s):
            raise ApiError("Only the people involved can do that", 403)
        self.exec("UPDATE shares SET status='declined', ended_by=?, ended=? WHERE id=?", (uid, _now(), sid))

    def end_share(self, uid, sid):
        s = self.q1("SELECT * FROM shares WHERE id=?", (sid,))
        if not s or s["status"] not in ("pending", "active"):
            raise ApiError("That share isn't active", 404)
        if not self._share_party(uid, s):
            raise ApiError("Only the people involved can do that", 403)
        self.exec("UPDATE shares SET status='ended', ended_by=?, ended=? WHERE id=?", (uid, _now(), sid))
        # Connections that existed only because of this share end with it.
        for l in self.q("SELECT id FROM links WHERE status='active' AND note=?", (f"via-share:{sid}",)):
            self._end_link_now(uid, l["id"])
    def set_share_access(self, uid, sid, access=None, include_bills=None):
        s = self.q1("SELECT * FROM shares WHERE id=?", (sid,))
        if not s or s["status"] not in ("pending", "active"):
            raise ApiError("That share isn't active", 404)
        self.require(uid, s["env_a"], "owner")   # only the account's side may widen or narrow it
        if access is not None:
            if access not in ("view", "edit"):
                raise ApiError("Access must be view or edit")
            self.exec("UPDATE shares SET access=? WHERE id=?", (access, sid))
        if include_bills is not None:
            self.exec("UPDATE shares SET include_bills=? WHERE id=?", (int(bool(include_bills)), sid))

    @staticmethod
    def bill_accounts(b):
        """Every account a scheduled item touches (paying account, transfer target, loan)."""
        ids = {b["account_id"]} - {None}   # (one that only reminds has no paying account)
        if b.get("kind") == "transfer" and b.get("to_account_id"):
            ids.add(b["to_account_id"])
        if b.get("kind") == "loan" and b.get("loan_account_id"):
            ids.add(b["loan_account_id"])
        return ids

    def shared_bill_sets(self, uid, sid):
        """For the environment a share points into: which of the source environment's
        accounts are shared there with their bills (seen), and which of those this person
        may also change (edit access and at least editor there)."""
        s = self.q1("SELECT * FROM shares WHERE id=? AND status='active'", (sid,))
        if not s:
            return set(), set()
        role = self.role(uid, s["env_b"])
        rows = self.q("SELECT account_a, access FROM shares WHERE env_a=? AND env_b=? AND status='active' "
                      "AND include_bills=1", (s["env_a"], s["env_b"]))
        seen = {r["account_a"] for r in rows}
        edit = {r["account_a"] for r in rows if r["access"] == "edit"} if role and ROLES[role] >= ROLES["editor"] else set()
        return seen, edit

    def bill_visible(self, b, acct):
        """Shown through a share of `acct` when the item involves that account."""
        return acct in self.bill_accounts(b)

    def incoming_bills(self, uid, env_id, days=31):
        """Upcoming scheduled items (bills, deposits, transfers, loan payments) that involve
        an account shared into env_id with its bills. Each item once, even when it moves
        money between two shared accounts."""
        out, seen_keys = [], set()
        for a in self.incoming_shares(uid, env_id):
            if not a["include_bills"]:
                continue
            _, edit = self.shared_bill_sets(uid, a["share_id"])
            for o in self.store(a["env_id"]).upcoming(days):
                key = (a["env_id"], o["id"], o["date"])
                if key in seen_keys or not self.bill_visible(o, a["id"]):
                    continue
                if (self.other_half(a["env_id"], o) or (None,))[0] == env_id:
                    continue   # (its other half is this environment's own item)
                seen_keys.add(key)
                out.append({**o, "share_id": a["share_id"], "share_env_id": a["env_id"],
                            "env_name": a["env_name"], "can_edit": self.bill_accounts(o) <= edit})
        out.sort(key=lambda r: (r["date"], r["payee"]))
        return out

    def shares_for(self, uid):
        """Shares this person deals with: offered to them, or touching environments they own."""
        mine = [e["id"] for e in self.my_envs(uid) if e["role"] == "owner"] or [-1]
        marks = ",".join("?" * len(mine))
        rows = self.q(f"SELECT * FROM shares WHERE env_a IN ({marks}) OR env_b IN ({marks}) OR target_user_id=? "
                      "ORDER BY id DESC", mine + mine + [uid])
        names = {u["id"]: u["display_name"] for u in self.users()}
        out = []
        for s in rows:
            a_role = self.role(uid, s["env_a"])
            for_me = s["target_user_id"] == uid or (not s["target_user_id"] and s["env_b"]
                                                    and self.role(uid, s["env_b"]) == "owner")
            out.append({**s, "env_a_name": self.env_name(s["env_a"]),
                        "env_b_name": self.env_name(s["env_b"]) if s["env_b"] else None,
                        "account_name": self.account_name(s["env_a"], s["account_a"]),
                        "created_by_name": names.get(s["created_by"]),
                        "target_name": names.get(s["target_user_id"]),
                        "i_own_a": a_role == "owner",
                        "needs_env": bool(s["target_user_id"]),
                        "can_approve": s["status"] == "pending" and bool(for_me),
                        "can_end": s["status"] in ("pending", "active") and self._share_party(uid, s)})
        return out

    def incoming_shares(self, uid, env_id):
        """Accounts shared into env_id, as this person sees them (balance and access)."""
        role = self.role(uid, env_id)
        if not role:
            return []
        out = []
        names = {u["id"]: u["display_name"] for u in self.users()}
        for s in self.q("SELECT * FROM shares WHERE env_b=? AND status='active' ORDER BY id", (env_id,)):
            try:
                acc = self.store(s["env_a"]).account(s["account_a"])
            except ApiError:
                continue
            if acc["details_only"]:
                continue   # (no register to look at while its owner keeps it as details only)
            out.append({"share_id": s["id"], "env_id": s["env_a"], "env_name": self.env_name(s["env_a"]),
                        "shared_by": names.get(s["created_by"], "someone"),
                        # (shared with this person directly: its own entry in the environment bar)
                        "direct": s["target_user_id"] == uid,
                        "id": acc["id"], "name": acc["name"], "type": acc["type"], "balance": acc["balance"],
                        "cleared_balance": acc["cleared_balance"], "balance_today": acc["balance_today"],
                        "liability": acc["liability"], "no_money": acc["no_money"],
                        "currency": acc["currency"], "has_loan": acc["has_loan"],   # (the loan tools' picker)
                        "closed": acc["closed"], "access": s["access"], "include_bills": bool(s["include_bills"]),
                        "can_edit": s["access"] == "edit" and ROLES[role] >= ROLES["editor"]})
        return out

    def direct_shares(self, uid):
        """Accounts shared with this person directly (active), each its own entry in the environment
        bar: the account, who shared it, its home and the environment it was put in."""
        names = {u["id"]: u["display_name"] or u["username"] for u in self.users()}
        out = []
        for s in self.q("SELECT * FROM shares WHERE status='active' AND target_user_id=? AND env_b>0 ORDER BY id", (uid,)):
            try:
                acc = self.store(s["env_a"]).account(s["account_a"])
            except ApiError:
                continue
            if acc["details_only"]:
                continue   # (no register to look at while its owner keeps it as details only)
            out.append({"share_id": s["id"], "env_id": s["env_a"], "env_b": s["env_b"], "account_id": acc["id"],
                        "name": acc["name"], "type": acc["type"], "shared_by": names.get(s["created_by"], "someone"),
                        "access": s["access"]})
        return out

    def tracker_scope(self, uid):
        """What this person may pay, for the Promotional Balances Tracker (Mike's ruling, 2026-12-09:
        "Tools like this should be environment neutral"): {environment: None} for each environment
        they can edit (every promotion there, cards and typed names), and {environment: {card ids}}
        for cards shared with edit access into an environment where they're at least an editor (only
        those cards' promotions). View access, by a view-only environment or a view share, adds
        nothing: it's someone else's to pay."""
        out, mine = {}, self.my_envs(uid)
        for e in mine:
            if ROLES.get(e["role"], 0) >= ROLES["editor"]:
                out[e["id"]] = None
        for e in mine:
            if ROLES.get(e["role"], 0) < ROLES["editor"]:
                continue
            for s in self.q("SELECT env_a, account_a FROM shares WHERE env_b=? AND status='active' AND access='edit'",
                            (e["id"],)):
                if s["env_a"] in out and out[s["env_a"]] is None:
                    continue
                out.setdefault(s["env_a"], set()).add(s["account_a"])
        return out

    def share_access(self, uid, sid):
        """(environment, account, may enter transactions) for opening a shared account."""
        s = self.q1("SELECT * FROM shares WHERE id=? AND status='active'", (sid,))
        if not s:
            raise ApiError("That account isn't shared any more", 403)
        role = self.role(uid, s["env_b"])
        if not role:
            raise ApiError("You don't have access to that environment", 403)
        self.store(s["env_a"]).refuse_details_only([s["account_a"]])
        return (s["env_a"], s["account_a"], s["access"] == "edit" and ROLES[role] >= ROLES["editor"],
                bool(s["include_bills"]))

    # ----- transfers between environments --------------------------------------------
    def statement_card(self, env_id, bill):
        """The card a scheduled payment goes into, as (its environment's store, its id), decided
        by where the money goes: the card the payment is kept for, a card here a plain transfer
        goes into, or a card in another environment reached through a connection. For the last
        two, only a card kept by statement balance. None when it isn't a card payment."""
        from .store import Store
        st = self.store(env_id)
        if bill.get("card_account_id"):
            return st, bill["card_account_id"]

        def kept_by_statement(s, aid):
            try:
                a = s.account(aid)
            except ApiError:
                return False
            return a["type"] in Store.CARD_TYPES and Store.card_statement_fields(
                dict(a, balance=0))["card_mode"] == "statement"

        if bill.get("x_link_id"):
            if (bill.get("x_dir") or "out") != "out":   # (arriving here: into a card here, from its own half)
                return (st, bill["account_id"]) if kept_by_statement(st, bill["account_id"]) else None
            l = self.q1("SELECT * FROM links WHERE id=?", (bill["x_link_id"],))
            if not l:
                return None
            end = (l["env_b"], l["account_b"]) if l["env_a"] == env_id else (l["env_a"], l["account_a"])
            try:
                cst = self.store(end[0])
            except ApiError:
                return None
            return (cst, end[1]) if kept_by_statement(cst, end[1]) else None
        if bill.get("kind") == "transfer" and bill.get("to_account_id") and kept_by_statement(st, bill["to_account_id"]):
            return st, bill["to_account_id"]
        return None

    def _statement_to_record(self, env_id, bill, data):
        """The card (see statement_card) whose statement was typed with this occurrence, or None. The balance
        typed decides it, nothing else; a reminder has none."""
        return self.statement_card(env_id, bill) if bill and not self.store(env_id).reminder_only(bill) \
            and data.get("statement_balance") not in (None, "") else None

    def enter_scheduled(self, env_id, bid, data=None):
        """Record one occurrence of a scheduled item in its register and move the
        schedule on. A transfer with another environment gets both sides."""
        data = dict(data or {})
        bill = self.store(env_id).q1("SELECT * FROM bills WHERE id=?", (bid,))
        card = self._statement_to_record(env_id, bill, data)
        if not card:
            return self._enter_payment(env_id, bill, bid, data)
        # A card kept by statement balance: the statement goes in first (dated its
        # closing day), then the payment, which defaults to the statement balance, or to
        # nothing when the balance is in the person's favor. The statement goes in the card's
        # own environment (another one, when the paying account lives there). All of it, or
        # (when anything is refused) none.
        cst, cid = card
        there = self.other_half(env_id, bill)
        envs = {env_id, *([there[0]] if there else [])}
        if bill.get("x_link_id"):
            envs.add(self.link_other_side(bill["x_link_id"], env_id, bill["account_id"])[0])
        with self.together(*envs):
            st = self.store(env_id)
            pay_date = parse_date(data.get("date") or bill["next_date"], "Date")
            day = cst.account(cid)["details"].get("statement_day")
            sdate = data.get("statement_date") or (cst.last_closing(day, pay_date) if day else pay_date).isoformat()
            in_favor = data.get("statement_in_favor") in (True, 1, "1", "true", "on")
            cst.enter_statement(cid, sdate, data["statement_balance"],
                                data.get("statement_category_id") if cst is st else None,
                                data.get("statement_split") if cst is st else None,
                                in_favor=in_favor, label="Statement balance")
            if data.get("amount") in (None, ""):
                data["amount"] = "0" if in_favor else data["statement_balance"]
            # $0 with a statement says no payment this time (Mike's ruling, 2026-12-29): on both halves of a
            # transfer between environments, and with no entry on either side.
            if not typed_amount(data["amount"], "Amount"):
                self.both_halves(env_id, bid, lambda s, n: s.pay_nothing(n, pay_date.isoformat()))
                return None
            return self._enter_payment(env_id, bill, bid, data)

    def skip_scheduled(self, env_id, bid, data=None):
        """Skip an occurrence. With a statement balance typed in its dialog, the statement is recorded and
        nothing is paid (Mike's ruling, 2026-12-29): the same as recording it with $0."""
        data = dict(data or {})
        bill = self.store(env_id).q1("SELECT * FROM bills WHERE id=?", (bid,))
        if self._statement_to_record(env_id, bill, data):
            self.enter_scheduled(env_id, bid, dict(data, amount="0"))
        else:
            self.both_halves(env_id, bid, lambda st, n: st.skip_bill(n))

    def _enter_payment(self, env_id, bill, bid, data):
        st = self.store(env_id)
        if not bill or not bill.get("x_link_id"):
            return st.enter_bill(bid, data)
        there = self.other_half(env_id, bill)
        with self.together(env_id, self.link_other_side(bill["x_link_id"], env_id, bill["account_id"])[0]):
            amount = typed_amount(data["amount"], "Amount", *({"in": KIND_SIGN["deposit"], "out": KIND_SIGN["bill"]}.get(bill.get("x_dir"), (None, None)))) \
                if data.get("amount") not in (None, "") else st.expected_amount(bill)
            if not amount:
                raise ApiError("Enter the amount for this time")
            date = data.get("date") or bill["next_date"]
            tid = self.cross_transfer(env_id, {
                "account_id": bill["account_id"], "date": date, "payee": bill["payee"], "memo": bill["memo"],
                "number": data.get("number") or "", "xlink_id": bill["x_link_id"],
                "received": data.get("received") if data.get("received") not in (None, "") else
                (f"{bill['received'] / 100:.2f}" if bill.get("received") else None),
                "amount_cents": -amount if bill["x_dir"] == "out" else amount})
            st.db.execute("INSERT INTO bill_history(bill_id,date,amount,transaction_id) VALUES(?,?,?,?)",
                          (bid, date, amount, tid))
            st._advance_bill(bill)
            st.changed()
            if there:   # (recorded on both sides at once: the other half is recorded and moves on too)
                ost, half = self.store(there[0]), there[1]
                x = ost.q1("SELECT id, date, amount FROM transactions WHERE id=(?)",
                           (st.q1("SELECT xtx_id FROM transactions WHERE id=?", (tid,))["xtx_id"],))
                ost.db.execute("INSERT INTO bill_history(bill_id,date,amount,transaction_id) VALUES(?,?,?,?)",
                               (half["id"], x["date"], abs(x["amount"]), x["id"]))
                now = st.q1("SELECT next_date, active FROM bills WHERE id=?", (bid,))
                ost.db.execute("UPDATE bills SET next_date=?, active=? WHERE id=?", (now["next_date"], now["active"], half["id"]))
                ost.changed()
        return tid

    def enter_automatic(self, env_id=None, min_gap=60):
        """Items marked "record it for me": every occurrence due by today is entered in
        its register on its own date, at its expected amount, and marked as recorded
        automatically. Items whose amount isn't known yet (varies, nothing to average)
        are left for the person. Runs at most once a minute per environment."""
        done = []
        envs = [env_id] if env_id else [e["id"] for e in self.q("SELECT id FROM environments")]
        now = time.time()
        for eid in envs:
            if now - self._auto_ran.get(eid, 0) < min_gap:
                continue
            self._auto_ran[eid] = now
            st = self.store(eid)
            t = dt.date.today().isoformat()
            skip = set()   # items it can't record (no amount to go by): left for the person
            for _ in range(24):   # several missed occurrences are caught up, but not forever
                due = [b for b in st.bills() if b.get("auto_enter") and not b["reminder"] and b["next_date"] <= t and b["id"] not in skip]
                if not due:
                    break
                for b in due:
                    if b["kind"] != "loan" and not b["amount"]:
                        skip.add(b["id"])
                        continue
                    try:
                        data = {} if b["kind"] == "loan" else {"amount": f"{b['amount'] / 100:.2f}"}
                        tid = self.enter_scheduled(eid, b["id"], data)
                        st.mark_auto(tid)
                        done.append({"env_id": eid, "payee": b["payee"], "date": b["next_date"], "amount": b["amount"]})
                    except ApiError:
                        skip.add(b["id"])
        return done

    def cross_transfer(self, env_id, data, tid=None):
        """Save a transfer whose other side is in another environment: the entry here
        and its mirror there (opposite amount), kept in step."""
        st = self.store(env_id)
        lid = int(data["xlink_id"])
        aid = int(data.get("account_id") or 0)
        other_env, other_acct = self.link_other_side(lid, env_id, aid)
        other = self.store(other_env)
        mine = dict(data)
        for k in ("xlink_id", "transfer_account_id", "category_id"):
            mine.pop(k, None)
        with self.together(env_id, other_env):
            old = st.q1("SELECT * FROM transactions WHERE id=?", (tid,)) if tid else None
            # The other side's opening date, checked before either side is written (audit card 14):
            # this side would otherwise be saved alone when the mirror is refused.
            from .store import today
            when = parse_date(mine.get("date") or today().isoformat(), "Date").isoformat()
            if not old or old["date"] != when:
                other.refuse_before_opening([other_acct], when)
            # (An old same-environment transfer partner is removed by save_transaction.)
            tid = st.save_transaction(mine, tid)
            row = st.q1("SELECT * FROM transactions WHERE id=?", (tid,))
            partner = {"account_id": other_acct, "date": row["date"], "payee": row["payee"], "memo": row["memo"]}
            ptid = row["xtx_id"] if row["xlink_id"] == lid else None
            if old and old["xlink_id"] and old["xlink_id"] != lid and old["xtx_id"]:
                self._delete_partner(env_id, old)
            if ptid and not other.q1("SELECT 1 FROM transactions WHERE id=?", (ptid,)):
                ptid = None
            was = other.q1("SELECT status, amount FROM transactions WHERE id=?", (ptid,)) if ptid else None
            if was:   # (the mirror keeps its own cleared/reconciled mark)
                partner["status"] = was["status"]
            # (between two currencies: what arrived there, or left it, as inside one environment)
            partner["amount_cents"] = Store.other_amount(st.account(aid), other.account(other_acct), row["amount"],
                                                         data.get("received"), was and was["amount"])
            ptid = other.save_transaction(partner, ptid)
            other.db.execute("UPDATE transactions SET xlink_id=?, xtx_id=? WHERE id=?", (lid, tid, ptid))
            st.db.execute("UPDATE transactions SET xlink_id=?, xtx_id=?, category_id=NULL WHERE id=?", (lid, ptid, tid))
        return tid

    def _delete_partner(self, env_id, row):
        """Delete the mirror of `row` (which lives in env_id). Entry numbers repeat
        between money files, so only the *other* environment is searched."""
        l = self.q1("SELECT * FROM links WHERE id=?", (row["xlink_id"],))
        if not l:
            return
        other_env = l["env_b"] if env_id == l["env_a"] else l["env_a"]
        st = self.store(other_env)
        p = st.q1("SELECT * FROM transactions WHERE id=? AND xlink_id=?", (row["xtx_id"], row["xlink_id"]))
        if p and p["xtx_id"] == row["id"]:
            st.delete_transaction(p["id"])

    def guard_cross(self, env_id, tid, data):
        """The entry lock for a transfer with another environment, checked before either side is
        touched: when this entry or its mirror there is cleared or reconciled, deleting it (data
        None) or changing more than its own status is refused."""
        st = self.store(env_id)
        row = st.q1("SELECT * FROM transactions WHERE id=?", (tid,))
        if not row or not row.get("xlink_id"):
            return
        mirror = None
        l = self.q1("SELECT * FROM links WHERE id=?", (row["xlink_id"],))
        if l:
            other_env = l["env_b"] if env_id == l["env_a"] else l["env_a"]
            try:
                mirror = self.store(other_env).q1("SELECT * FROM transactions WHERE id=? AND xlink_id=?",
                                                  (row["xtx_id"], row["xlink_id"]))
            except ApiError:
                mirror = None
        locked = [r for r in (row, mirror) if r and r["status"] in Store.LOCKED]
        if not locked:
            return
        who = "This entry" if row["status"] in Store.LOCKED else "The other side of this transfer"
        if data is None:
            raise Store._locked_error(locked[0]["status"], who)
        try:
            amount = int(data["amount_cents"]) if data.get("amount_cents") is not None else (
                to_cents(data.get("amount")) if data.get("amount") not in (None, "")
                else to_cents(data.get("deposit")) - to_cents(data.get("payment")))
            got = abs(to_cents(data["received"])) if data.get("received") not in (None, "") else None
        except (ApiError, ValueError, TypeError):
            amount = got = None
        same = (got in (None, abs(mirror["amount"]) if mirror else None) and int(data.get("account_id") or 0) == row["account_id"] and str(data.get("date") or "")[:10] == row["date"]
                and (data.get("payee") or "").strip() == row["payee"] and (data.get("memo") or "").strip() == row["memo"]
                and str(data.get("number") or "").strip() == (row["number"] or "") and amount == row["amount"]
                and int(data.get("xlink_id") or 0) == row["xlink_id"])
        if not same:
            raise Store._locked_error(locked[0]["status"], who)

    def detach_cross(self, env_id, tid):
        """Before a cross-environment transfer is deleted or turned into something else,
        remove its mirror in the other environment."""
        st = self.store(env_id)
        row = st.q1("SELECT * FROM transactions WHERE id=?", (tid,))
        if row and row.get("xlink_id"):
            self._delete_partner(env_id, row)
            with st.lock:
                st.db.execute("UPDATE transactions SET xlink_id=NULL, xtx_id=NULL WHERE id=?", (tid,))
                st.db.commit()

    def decorate(self, env_id, rows):
        """Label cross-environment transfers as 'Transfer to Business Checking (Business)'."""
        cache = {}
        for r in rows:
            if r.get("xlink_id"):
                key = (r["xlink_id"], r["account_id"])
                if key not in cache:
                    try:
                        oe, oa = self.link_other_side(r["xlink_id"], env_id, r["account_id"])
                        cache[key] = f"{self.account_name(oe, oa)} ({self.env_name(oe)})"
                    except ApiError:
                        cache[key] = "another environment"
                r["category_label"] = ("Transfer to " if r["amount"] < 0 else "Transfer from ") + cache[key]
        return rows
