"""The money file: accounts, transactions, categories, bills, budget and settings.

Everything lives in one SQLite file. Amounts are stored in cents: a positive
amount puts money into an account, a negative one takes it out.
"""

import calendar
import contextlib
import datetime as dt
import json
import os
import re
import sqlite3
import tempfile
import threading
import time
from decimal import ROUND_HALF_UP, Decimal

from . import currencies, defaults

SCHEMA = """
CREATE TABLE IF NOT EXISTS accounts (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    type TEXT NOT NULL,
    opening_balance INTEGER NOT NULL DEFAULT 0,
    opening_date TEXT NOT NULL,
    closed INTEGER NOT NULL DEFAULT 0,
    favorite INTEGER NOT NULL DEFAULT 0,
    notes TEXT NOT NULL DEFAULT '',
    reconciled_balance INTEGER,
    reconciled_date TEXT
);
CREATE TABLE IF NOT EXISTS categories (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    parent_id INTEGER REFERENCES categories(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,            -- income | expense | none
    tax_related INTEGER NOT NULL DEFAULT 0,
    in_budget INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS transactions (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    date TEXT NOT NULL,
    number TEXT NOT NULL DEFAULT '',
    payee TEXT NOT NULL DEFAULT '',
    category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
    memo TEXT NOT NULL DEFAULT '',
    amount INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT '',   -- '' | C (cleared) | R (reconciled)
    transfer_id INTEGER,
    created TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS tx_account_date ON transactions(account_id, date);
CREATE INDEX IF NOT EXISTS tx_category ON transactions(category_id);
CREATE TABLE IF NOT EXISTS payees (
    name TEXT PRIMARY KEY COLLATE NOCASE,
    category_id INTEGER,
    last_amount INTEGER,
    used INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS bills (
    id INTEGER PRIMARY KEY,
    kind TEXT NOT NULL,              -- bill | deposit | transfer
    payee TEXT NOT NULL DEFAULT '',
    account_id INTEGER REFERENCES accounts(id) ON DELETE CASCADE,  -- none: only a reminder (see Store.reminder_only)
    to_account_id INTEGER REFERENCES accounts(id) ON DELETE CASCADE,
    category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
    amount INTEGER NOT NULL,         -- always positive
    frequency TEXT NOT NULL,
    next_date TEXT NOT NULL,
    anchor_day INTEGER NOT NULL,
    memo TEXT NOT NULL DEFAULT '',
    active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS budget (
    category_id INTEGER PRIMARY KEY REFERENCES categories(id) ON DELETE CASCADE,
    amount INTEGER NOT NULL           -- per month, cents
);
CREATE TABLE IF NOT EXISTS loans (
    account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
    original_amount INTEGER NOT NULL,     -- cents
    apr REAL NOT NULL,                    -- percent per year
    payments_per_year INTEGER NOT NULL,
    num_payments INTEGER NOT NULL,
    first_payment TEXT NOT NULL,
    payment_mode TEXT NOT NULL,           -- calc | fixed
    payment INTEGER NOT NULL,             -- principal + interest per payment, cents
    escrow INTEGER NOT NULL DEFAULT 0,    -- per payment, cents
    escrow_category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
    escrow_account_id INTEGER REFERENCES accounts(id) ON DELETE SET NULL,
    interest_category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
    pay_from_account_id INTEGER REFERENCES accounts(id) ON DELETE SET NULL,
    payee TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS backup_log (
    id INTEGER PRIMARY KEY,
    at TEXT NOT NULL,
    kind TEXT NOT NULL,
    destination TEXT NOT NULL,
    name TEXT NOT NULL,
    ok INTEGER NOT NULL,
    message TEXT NOT NULL DEFAULT ''
);
"""


class ApiError(Exception):
    """A message for the person. `field` names the form field it's about (the screen
    marks that field and puts the cursor there)."""

    def __init__(self, message, status=400, field=None):
        super().__init__(message)
        self.status = status
        self.field = field


class about:
    """`with about("due_day"):` tags any ApiError raised inside with that field."""

    def __init__(self, field):
        self.field = field

    def __enter__(self):
        return self

    def __exit__(self, typ, err, tb):
        if isinstance(err, ApiError) and not err.field:
            err.field = self.field
        return False


# Connection.serialize() came with Python 3.11; 3.10 copies through a temporary file instead.
_SERIALIZE = hasattr(sqlite3.Connection, "serialize")


def db_bytes(conn):
    """A consistent copy of a whole SQLite database, as bytes (for backups)."""
    if _SERIALIZE:
        mem = sqlite3.connect(":memory:")
        try:
            conn.backup(mem)
            return bytes(mem.serialize())
        finally:
            mem.close()
    fd, tmp = tempfile.mkstemp(suffix=".db")
    os.close(fd)
    try:
        dst = sqlite3.connect(tmp)
        try:
            conn.backup(dst)
        finally:
            dst.close()
        with open(tmp, "rb") as f:
            return f.read()
    finally:
        try:
            os.remove(tmp)
        except OSError:
            pass


def today():
    # Dates (what counts as today: bills due, the budget month, automatic entries) follow the
    # install's own clock, never a viewer's timezone (rule 127: only displayed times convert).
    return dt.date.today()


def utc_stamp():
    """A time to store (rule 127): UTC (see timez). Shown converted to each viewer's timezone."""
    from .timez import utc_stamp as now
    return now()


def web_address(w, field="website"):
    """A website someone typed, for a link: "chase.com" becomes https://chase.com; anything
    that isn't an http(s) address is refused (so a link can never run code)."""
    w = str(w or "").strip()
    if not w:
        return ""
    bad = ApiError("The website must be a web address, like https://www.example.com", field=field)
    if not re.match(r"(?i)^https?://", w):
        if ":" in w.split("/")[0] or not re.match(r"^[\w.-]+\.[a-z]{2,}", w, re.I):
            raise bad
        w = "https://" + w
    if re.search(r"\s", w) or len(w) > 300:
        raise bad
    return w


def site_of(details):
    """An account's website as a link, from its details (a JSON text or a dict): saved ones
    without https:// ("ulta.com/pay", typed before addresses were tidied, or imported) count
    too. Empty when there's none, or it isn't a web address."""
    try:
        d = json.loads(details or "{}") if isinstance(details, str) else (details or {})
        return web_address((d or {}).get("website") or "")
    except (ValueError, ApiError, AttributeError):
        return ""


def parse_date(s, field="Date"):
    try:
        return dt.date.fromisoformat(str(s)[:10])
    except Exception:
        raise ApiError(f"'{field}' must be a date like 2026-01-31")


def normalize_number(v):
    """An amount as typed, in any of the styles used in the Americas and Europe, as plain
    digits with a decimal point: "$1,234.56", "R$ 1.234,56", "1 234,56", "1234,5", "(12.00)".
    The last of "," and "." is the decimal mark when both appear; one alone is the decimal
    mark unless exactly three digits follow it (then it groups thousands: "1,080", "1.080"), except
    after nothing or a lone 0, as in strict_number: "0.125" and ".125" are always decimals."""
    s = re.sub(r"[^\d,.\-()]", "", str(v))
    if "," in s and "." in s:
        dec = "," if s.rfind(",") > s.rfind(".") else "."
        s = s.replace("." if dec == "," else ",", "").replace(dec, ".")
    elif "," in s or "." in s:
        mark = "," if "," in s else "."
        parts = s.split(mark)
        if len(parts) > 2 or (len(parts[-1].rstrip(")")) == 3 and parts[0].lstrip("-(") not in ("", "0")):
            s = s.replace(mark, "")
        else:
            s = s.replace(",", ".")
    return s


def file_number_sign(v):
    """A bank file's amount as (negative, the number itself): what stands before its first digit and
    after its last (a currency sign, a space, a minus, parentheses...) is set aside and read for its
    sign first (audit card 5, Mike's direction): a minus there, before or after the number ("59.99-",
    "-$5", "$-5"), or parentheses around it, make it negative. A decimal mark just before the first
    digit (".99") stays with the number."""
    s = str(v).strip()
    digits = [i for i, ch in enumerate(s) if ch.isdigit()]
    if not digits:
        return False, s
    first, last = digits[0], digits[-1] + 1
    while first and s[first - 1] in ".,":
        first -= 1
    lead, body, trail = s[:first], s[first:last], s[last:]
    neg = "-" in lead or "-" in trail or ("(" in lead and ")" in trail)
    return neg, body


# The most a single amount may be: one trillion currency units (finding 84). Amounts are exact whole
# cents (well under 2^53, so they stay exact in the screens too).
AMOUNT_MAX_CENTS = 10 ** 14


def strict_number(v, field=None):
    """A TYPED amount, read strictly (finding 66; the screens' parseAmount reads exactly the same): only
    digits, "," and "." (decimal mark or thousands), one leading sign or parentheses around it, and
    spaces (the French "1 234,56"). Letters and currency symbols are refused (the account already says
    its currency), as are a sign inside the number ("12-3") and separators that don't make a well-formed
    reading ("1.2.3", "1,2.3.4"). "0.125" (and "0,125") is always a decimal. Well-formed readings are as
    before: "3.459" groups thousands (3459), "1,234.56" and "1.234,56" are 1234.56. Returns plain digits
    with a decimal point and a leading "-" for a negative ("" for no amount). `field` is the box's label
    on the screen, which a refusal names (audit card 39); None where no label fits: no name then."""
    bad = ApiError((f"'{field}' could not be read as an amount" if field else "The amount could not be read")
                   + ": type digits with a decimal mark, without letters or symbols")
    s = str(v).replace(" ", " ").replace(" ", " ").strip()
    if s == "":
        return ""
    if not re.fullmatch(r"[\d,.\-+() ]+", s):
        raise bad
    t = s.replace(" ", "")
    m = re.fullmatch(r"([+-]?)([\d.,]+)|\(([\d.,]+)\)", t)
    if not m or not re.search(r"\d", t):
        raise bad
    neg = m.group(1) == "-" or m.group(3) is not None
    body = m.group(2) if m.group(2) is not None else m.group(3)
    groups_ok = lambda g: bool(g) and 1 <= len(g[0]) <= 3 and g[0].isdigit() and all(len(x) == 3 and x.isdigit() for x in g[1:])
    commas, dots = body.count(","), body.count(".")
    if commas and dots:
        dec = "," if body.rfind(",") > body.rfind(".") else "."
        th = "." if dec == "," else ","
        if body.count(dec) != 1:
            raise bad
        whole, frac = body.split(dec)
        if not frac.isdigit() or th not in whole or not groups_ok(whole.split(th)):
            raise bad
        num = whole.replace(th, "") + "." + frac
    elif commas or dots:
        mark = "," if commas else "."
        parts = body.split(mark)
        if len(parts) == 2:
            whole, frac = parts
            if not (whole == "" or whole.isdigit()) or not (frac == "" or frac.isdigit()) or (whole == "" and frac == ""):
                raise bad
            if whole not in ("", "0") and len(frac) == 3:
                num = whole + frac                               # (1,080 / 3.459: thousands)
            else:
                num = (whole or "0") + "." + (frac or "0")      # (a decimal mark; 0.125 always a decimal)
        elif groups_ok(parts):
            num = "".join(parts)                                 # (1.234.567: thousands)
        else:
            raise bad
    else:
        num = body
    return ("-" if neg else "") + num


def half_up_cents(s):
    """Plain digits (a decimal point, a leading "-") as whole cents, half a cent rounded up as the
    screens' toFixed(2) does: 0.125 is 13 cents, -0.125 is -13 (audit card 37). Read exactly, never
    through a float."""
    n = Decimal(s)
    if abs(n) > AMOUNT_MAX_CENTS:   # (far over the ceiling, refused by to_cents: nothing to round)
        return int(n) * 100
    return int(n.quantize(Decimal("0.01"), ROUND_HALF_UP) * 100)


def to_cents(v, field=None, strict=True):
    """An amount as whole cents. strict (the default): as typed in a field, read by strict_number.
    strict=False: a bank file's amount (imports), read leniently as ever (normalize_number strips what
    isn't a number). Either way an amount over one trillion is refused (finding 84)."""
    if v is None or v == "":
        return 0
    if strict:
        s = strict_number(v, field)
        if s == "":
            return 0
        cents = half_up_cents(s)
    else:
        try:
            neg, s = file_number_sign(v)
            cents = half_up_cents(normalize_number(s))
            cents = -cents if neg else cents
        except Exception:
            raise ApiError(f"'{field}' must be a number" if field else "The amount must be a number")
    if abs(cents) > AMOUNT_MAX_CENTS:
        raise ApiError("Amount is too large.")
    return cents


DEPOSIT_NEGATIVE = "A deposit can't be negative: enter it as a withdrawal, or leave out the minus sign."
WITHDRAWAL_POSITIVE = "A withdrawal can't be positive: enter it as a deposit, or leave out the plus sign."
# A scheduled item's amount takes its direction from its kind (a transfer moves a magnitude: either sign
# reads the same, as before).
KIND_SIGN = {"bill": ("-", "A bill's amount can't be positive: leave out the plus sign."),
             "deposit": ("+", "A deposit's amount can't be negative: leave out the minus sign.")}


def typed_amount(v, field=None, sign=None, conflict=None):
    """A typed amount as a magnitude (finding 76: amounts are magnitudes; their direction comes from the
    kind of thing they are). sign "+": the field implies a positive figure or money in, so a typed minus
    or parentheses contradicts it; "-": it implies money out, so a typed "+" contradicts it (a minus
    agrees: -45.67 pasted into a withdrawal is fine). A contradiction is refused with `conflict` (always
    given with a sign). None: no implied direction (the sign is dropped, as before)."""
    cents = to_cents(v, field)
    if sign == "+" and cents < 0:
        raise ApiError(conflict)
    if sign == "-" and str(v).strip().startswith("+"):
        raise ApiError(conflict)
    return abs(cents)


def add_months(d, months, day=None):
    y = d.year + (d.month - 1 + months) // 12
    m = (d.month - 1 + months) % 12 + 1
    last = calendar.monthrange(y, m)[1]
    return dt.date(y, m, min(day or d.day, last))


# Frequencies counted in whole months: these can fall on the last day of the month.
MONTH_BASED = ("Monthly", "Every other month", "Every three months", "Twice a year", "Yearly", "Every other year")


def next_occurrence(d, frequency, anchor_day):
    """The date after d for a bill repeating at this frequency (None = done)."""
    if frequency == "Daily":
        return d + dt.timedelta(days=1)
    if frequency == "Weekly":
        return d + dt.timedelta(weeks=1)
    if frequency == "Every other week":
        return d + dt.timedelta(weeks=2)
    if frequency == "Every four weeks":
        return d + dt.timedelta(weeks=4)
    if frequency == "Twice a month":
        # Two dates a month, 15 days apart: e.g. the 1st and 16th, or the 15th and 30th.
        low, high = (anchor_day, anchor_day + 15) if anchor_day <= 15 else (anchor_day - 15, anchor_day)
        month_len = calendar.monthrange(d.year, d.month)[1]
        if d.day < min(high, month_len):
            return dt.date(d.year, d.month, min(high, month_len))
        return add_months(dt.date(d.year, d.month, 1), 1, low)
    if frequency == "Monthly":
        return add_months(d, 1, anchor_day)
    if frequency == "Every other month":
        return add_months(d, 2, anchor_day)
    if frequency == "Every three months":
        return add_months(d, 3, anchor_day)
    if frequency == "Twice a year":
        return add_months(d, 6, anchor_day)
    if frequency == "Yearly":
        return add_months(d, 12, anchor_day)
    if frequency == "Every other year":
        return add_months(d, 24, anchor_day)
    return None  # Only once


def prev_occurrence(d, frequency, anchor_day):
    """The date before d for a bill repeating at this frequency (the one next_occurrence
    steps on from to reach d; None for a bill that happens only once)."""
    days = {"Daily": 1, "Weekly": 7, "Every other week": 14, "Every four weeks": 28}.get(frequency)
    if days:
        return d - dt.timedelta(days=days)
    if frequency == "Twice a month":
        low, high = (anchor_day, anchor_day + 15) if anchor_day <= 15 else (anchor_day - 15, anchor_day)
        month_len = calendar.monthrange(d.year, d.month)[1]
        if d.day >= min(high, month_len) and d.day > low:
            return dt.date(d.year, d.month, min(low, month_len))
        p = add_months(dt.date(d.year, d.month, 1), -1, 1)
        return dt.date(p.year, p.month, min(high, calendar.monthrange(p.year, p.month)[1]))
    months = {"Monthly": 1, "Every other month": 2, "Every three months": 3, "Twice a year": 6,
              "Yearly": 12, "Every other year": 24}.get(frequency)
    return add_months(d, -months, anchor_day) if months else None


# ----- the register's column filters (Mike's design, 1.0.19 panels) ---------------------------
# One filter per column, all combined (a row must pass every one, and the search). Text columns
# (payee, category, memo) and Status are checklists: the values ticked, any one of them (OR); there
# is no "contains" filter. Status values: C, R or U (Uncleared). A Date filter is one choice: a
# preset (last7, last30: rolling, ending today; this_month, last_month), a whole month (month +
# year), or a From/To range (bounds included; a single day is a range on one day). An Amount filter
# is Equals or a From/To range, by absolute value. A range's From alone is on or after, To alone on
# or before; a reversed range matches nothing (never swapped). The screen keeps only the choice
# touched last, so only one is ever sent. In/Out: only In is money in, only Out money out, neither
# or both is all.
DATE_PRESETS = ("last7", "last30", "this_month", "last_month")
LIST_COLUMNS = ("payee", "category", "memo", "status")


def ticked_values(f, k):
    """A checklist column's ticked values (a list). Anything else (text to search for) is refused:
    there is no "contains" filter."""
    v = f.get(k)
    if v is None or v == "" or v == []:
        return []
    if not isinstance(v, list):
        raise ApiError(f"The {k} filter is a list of values to include", field=k)
    return [str(x) for x in v if str(x) != ""]


def register_filters_active(f):
    """Whether anything in these column filters filters (what puts the clear symbol up)."""
    if not isinstance(f, dict):
        return False
    if any(isinstance(f.get(k), list) and any(str(x) != "" for x in f[k]) for k in LIST_COLUMNS):
        return True
    d, a = f.get("date") or {}, f.get("amount") or {}
    if any(str(d.get(k) or "").strip() for k in ("from", "to", "month", "year", "preset")):
        return True
    return any(str(a.get(k) or "").strip() for k in ("from", "to", "equals")) or bool(a.get("in")) != bool(a.get("out"))


def date_filter_bounds(d, t=None):
    """The (first, last) days a Date filter covers, as ISO text (either may be None: open), or
    "none" for a filter nothing can match (a reversed range)."""
    t = t or today()
    if not d:
        return (None, None)
    if d.get("preset"):
        p = d["preset"]
        if p == "last7":
            return ((t - dt.timedelta(days=6)).isoformat(), t.isoformat())
        if p == "last30":
            return ((t - dt.timedelta(days=29)).isoformat(), t.isoformat())
        first = t.replace(day=1)
        if p == "last_month":
            first = add_months(first, -1, 1)
        if p in ("this_month", "last_month"):
            return (first.isoformat(), (add_months(first, 1, 1) - dt.timedelta(days=1)).isoformat())
        raise ApiError("Unknown date preset", field="date_preset")
    if d.get("month") and d.get("year"):   # a whole month
        try:
            first = dt.date(int(d["year"]), int(d["month"]), 1)
        except (TypeError, ValueError):
            raise ApiError("Choose a month and a year", field="date_month")
        return (first.isoformat(), (add_months(first, 1, 1) - dt.timedelta(days=1)).isoformat())
    lo = parse_date(d["from"], "From").isoformat() if d.get("from") else None
    hi = parse_date(d["to"], "To").isoformat() if d.get("to") else None
    if lo and hi and lo > hi:
        return "none"
    return (lo, hi)


def amount_filter_bounds(a):
    """The (smallest, largest) absolute amounts in cents an Amount filter covers (None: open),
    or "none" for a reversed range."""
    if not a:
        return (None, None)
    if str(a.get("equals") or "").strip():
        v = abs(to_cents(a["equals"], "Equals"))
        return (v, v)
    lo = abs(to_cents(a["from"], "From")) if str(a.get("from") or "").strip() else None
    hi = abs(to_cents(a["to"], "To")) if str(a.get("to") or "").strip() else None
    if lo is not None and hi is not None and lo > hi:
        return "none"
    return (lo, hi)


REGISTER_TEXT = {"payee": "payee", "category": "category_label", "memo": "memo"}
RECENT_DAYS = 90


def register_values(rows, t=None):
    """The distinct values of each text column (payee, category, memo) for the filter panels:
    "recent" from the account's previous 90 days (today included), shown when a panel opens, and
    "all" from the whole register, searched as soon as the person types. Sorted A to Z, any case."""
    t = t or today()
    since, until = (t - dt.timedelta(days=RECENT_DAYS - 1)).isoformat(), t.isoformat()
    out = {}
    for k, fld in REGISTER_TEXT.items():
        recent, every = set(), set()
        for r in rows:
            v = str(r.get(fld) or "")
            if not v.strip():
                continue
            every.add(v)
            if since <= (r.get("date") or "") <= until:
                recent.add(v)
        key = lambda s: (s.casefold(), s)
        out[k] = {"recent": sorted(recent, key=key), "all": sorted(every, key=key)}
    return out


def filter_register(rows, f, t=None):
    """The register rows that pass every column filter. A split payment (its lines share a group)
    passes or fails as one entry: its total amount, any line's text."""
    dates, amounts = date_filter_bounds(f.get("date"), t), amount_filter_bounds(f.get("amount"))
    if dates == "none" or amounts == "none":
        return []
    a = f.get("amount") or {}
    want_in, want_out = bool(a.get("in")), bool(a.get("out"))
    lists = {k: set(ticked_values(f, k)) for k in REGISTER_TEXT}
    field = REGISTER_TEXT
    status = {{"U": ""}.get(s.upper(), s.upper()) for s in ticked_values(f, "status")}
    units = {}
    for r in rows:
        units.setdefault(("g", r["group_id"]) if r.get("group_id") else ("t", r["id"]), []).append(r)

    def passes(lines):
        top = lines[0]
        total = sum(x["amount"] for x in lines)
        if dates[0] and top["date"] < dates[0] or dates[1] and top["date"] > dates[1]:
            return False
        if amounts[0] is not None and abs(total) < amounts[0] or amounts[1] is not None and abs(total) > amounts[1]:
            return False
        if want_in != want_out and (total > 0) != want_in:
            return False
        if status and (top.get("status") or "") not in status:
            return False
        for k, v in lists.items():
            if v and not any(str(x.get(field[k]) or "") in v for x in lines):
                return False
        return True
    keep = {k for k, lines in units.items() if passes(lines)}
    return [r for r in rows if (("g", r["group_id"]) if r.get("group_id") else ("t", r["id"])) in keep]


def guess_frequency(dates):
    """How often something repeats, from its dates (ISO, oldest first, one per time it
    happened): the median gap of the last 12 (see MECHANICS.md, "Schedule… from a register
    entry"). Returns (frequency, last day of the month)."""
    if len(dates) < 2:
        return "Monthly", False
    ds = [dt.date.fromisoformat(d) for d in dates]
    gaps = [g for g in ((b - a).days for a, b in zip(ds, ds[1:])) if g > 0][-12:]
    if not gaps:
        return "Monthly", False
    med = sorted(gaps)[len(gaps) // 2]
    recent = ds[-6:]
    month_end = all(d.day == calendar.monthrange(d.year, d.month)[1] for d in recent)
    if med <= 3:
        f = "Daily"
    elif med <= 10:
        f = "Weekly"
    elif med <= 18:
        # Every 14 days exactly, or the same few days of the month (the 1st and the 15th)?
        f = "Every other week" if all(g == 14 for g in gaps) else \
            ("Twice a month" if len({d.day for d in recent}) <= 3 else "Every other week")
    elif med <= 29 and all(g == 28 for g in gaps):
        f = "Every four weeks"
    elif med <= 45:
        f = "Monthly"
    elif med <= 75:
        f = "Every other month"
    elif med <= 120:
        f = "Every three months"
    elif med <= 250:
        f = "Twice a year"
    elif med <= 500:
        f = "Yearly"
    else:
        f = "Every other year"
    return f, month_end and f in MONTH_BASED[:5]


DEFAULT_BACKUP = {
    # Original defaults (mnyob99.dll 0x242a8afc): back up on close, keep 3,
    # compress, scheduled backup every 14 days, keep 3.
    "on_change": True,
    "keep_change": 3,
    "idle_minutes": 5,
    "scheduled": True,
    "interval_days": 14,
    "keep_scheduled": 3,
    # Kept on top of those (a daily / weekly / monthly rotation): the last backup of each
    # of the latest 7 days, 4 weeks and 12 months that have one.
    "keep_daily": 7,
    "keep_weekly": 4,
    "keep_monthly": 12,
    "compress": True,
    "local_enabled": True,
    "local_dir": "",
    "webdav_enabled": False,
    "webdav_url": "",
    "webdav_user": "",
    "webdav_password": "",
    "last_scheduled": None,
}


class Store:
    def __init__(self, path):
        self.path = path
        self.lock = threading.RLock()
        self.dirty_since = None      # time of the first change not yet backed up
        self.last_change = None
        self._depth = 0              # how deep in atomic() (audit card 13)
        self._held_log = []          # change-history rows waiting for atomic()'s commit
        self._open()

    # ----- connection -------------------------------------------------
    def _open(self):
        os.makedirs(os.path.dirname(os.path.abspath(self.path)), exist_ok=True)
        self.db = sqlite3.connect(self.path, check_same_thread=False)
        self.db.row_factory = sqlite3.Row
        self.db.execute("PRAGMA foreign_keys = ON")
        self.db.executescript(SCHEMA)
        self._migrate()
        if not self.db.execute("SELECT 1 FROM categories LIMIT 1").fetchone():
            self._seed_categories()
        self._commit()
        self._sweep_history()
        self._add_new_categories()
        self._name_starting_categories()
        # fx(amount, account_id): an amount in this file's main currency, for totals across
        # accounts (see _fx_load); NULL, so SUM leaves it out, when there's no rough rate.
        self._fx = None
        self.db.create_function("fx", 2, self._fx_sql, deterministic=True)

    # ----- currencies ---------------------------------------------------
    def money_settings(self):
        """The main currency (totals and the budget are in it) and the rough rates typed in
        for the others: {"home": "USD", "rates": {"BRL": "0.18"}} (1 BRL ≈ 0.18 USD)."""
        rates = self.get_setting("rough_rates", {}) or {}
        return {"home": self.get_setting("home_currency", currencies.DEFAULT) or currencies.DEFAULT,
                "rates": {k: v for k, v in rates.items() if k in currencies.CODES and v}}

    def set_money_settings(self, data):
        ms = self.money_settings()
        with about("home"):
            try:
                home = currencies.clean_code(data.get("home"), ms["home"]) if "home" in data else ms["home"]
            except ValueError as e:
                raise ApiError(str(e))
        rates = dict(ms["rates"])
        for code, v in (data.get("rates") or {}).items():
            with about("rate_" + str(code)):
                try:
                    code = currencies.clean_code(code)
                    rates[code] = currencies.clean_rate(v)
                except ValueError as e:
                    raise ApiError(str(e))
        rates = {k: v for k, v in rates.items() if v and k != home}
        with self.lock:
            self.set_setting("home_currency", home)
            self.set_setting("rough_rates", rates)
            self._fx = None
            self.changed()
        return self.money_settings()

    def _fx_load(self):
        ms = self.money_settings()
        rates = {k: float(v) for k, v in ms["rates"].items()}
        rates[ms["home"]] = 1.0
        self._fx = ({r["id"]: rates.get(r["currency"]) for r in
                     self.db.execute("SELECT id, currency FROM accounts").fetchall()}, ms["home"])
        return self._fx

    def _fx_sql(self, amount, account_id):
        if amount is None:
            return None
        fx = self._fx or self._fx_load()
        if account_id not in fx[0]:
            fx = self._fx_load()   # an account added since
        k = fx[0].get(account_id, 1.0)
        return None if k is None else (amount if k == 1.0 else int(round(amount * k)))

    def to_home(self, cents, code):
        """An amount in another currency, in the main one (rough rate); None without a rate."""
        ms = self.money_settings()
        if code == ms["home"]:
            return cents
        r = ms["rates"].get(code)
        return int(round(cents * float(r))) if r else None

    def _migrate(self):
        """Add columns that newer versions use to money files made by older ones."""
        def cols(table):
            return {r[1] for r in self.db.execute(f"PRAGMA table_info({table})")}
        if "group_id" not in cols("transactions"):
            # Lines of one payment (e.g. principal + interest + escrow) share a group.
            self.db.execute("ALTER TABLE transactions ADD COLUMN group_id INTEGER")
        if "loan_account_id" not in cols("bills"):
            self.db.execute("ALTER TABLE bills ADD COLUMN loan_account_id INTEGER")
        if "xlink_id" not in cols("transactions"):
            # Transfers with an account in another environment: the connection and the
            # id of the mirror entry in that environment's money file.
            self.db.execute("ALTER TABLE transactions ADD COLUMN xlink_id INTEGER")
            self.db.execute("ALTER TABLE transactions ADD COLUMN xtx_id INTEGER")
        if "amount_mode" not in cols("bills"):
            # fixed = same each time; average = the amount varies: expect the average
            # of the last `average_count` recorded amounts (the estimate until then).
            self.db.execute("ALTER TABLE bills ADD COLUMN amount_mode TEXT NOT NULL DEFAULT 'fixed'")
            self.db.execute("ALTER TABLE bills ADD COLUMN average_count INTEGER NOT NULL DEFAULT 12")
        if "x_link_id" not in cols("bills"):
            # Scheduled transfers with an account in another environment (through a
            # connection): which one, which way ('out' leaves account_id, 'in' arrives),
            # and the other account's name for display.
            self.db.execute("ALTER TABLE bills ADD COLUMN x_link_id INTEGER")
            self.db.execute("ALTER TABLE bills ADD COLUMN x_dir TEXT")
            self.db.execute("ALTER TABLE bills ADD COLUMN x_label TEXT")
        if "details" not in cols("accounts"):
            # Optional account details (bank, numbers, rates, card due day...) as JSON.
            self.db.execute("ALTER TABLE accounts ADD COLUMN details TEXT NOT NULL DEFAULT '{}'")
        if "auto" not in cols("bills"):
            # auto: it happens by itself (autopay, automatic transfer, direct deposit);
            # auto_enter: MoneyThistle records it in the register on its date.
            self.db.execute("ALTER TABLE bills ADD COLUMN auto INTEGER NOT NULL DEFAULT 0")
            self.db.execute("ALTER TABLE bills ADD COLUMN auto_enter INTEGER NOT NULL DEFAULT 0")
        if "fitid" not in cols("transactions"):
            # The bank's own id for an imported entry (OFX FITID): never imported twice.
            self.db.execute("ALTER TABLE transactions ADD COLUMN fitid TEXT")
        if "seq" not in cols("transactions"):
            # Order within a day in a register (moved by the person; 0 = as entered).
            self.db.execute("ALTER TABLE transactions ADD COLUMN seq INTEGER NOT NULL DEFAULT 0")
        if "auto" not in cols("transactions"):
            # Entries MoneyThistle recorded by itself from an automatic scheduled item.
            self.db.execute("ALTER TABLE transactions ADD COLUMN auto INTEGER NOT NULL DEFAULT 0")
        if "tax_year" not in cols("transactions"):
            # An HSA contribution made Jan 1 - Apr 15 can count for the year before.
            self.db.execute("ALTER TABLE transactions ADD COLUMN tax_year INTEGER")
        if "card_account_id" not in cols("bills"):
            # The scheduled payment a credit card's details keep up to date.
            self.db.execute("ALTER TABLE bills ADD COLUMN card_account_id INTEGER")
        if "x_card" not in cols("bills"):
            # A card in another environment paid from here: "<its environment>:<its account>".
            self.db.execute("ALTER TABLE bills ADD COLUMN x_card TEXT")
        if "card_auto" not in cols("bills"):
            # While a card is kept as details only, its payment is a plain bill: 1 marks the one the
            # card's own details scheduled, so they manage that one (and no other) again afterwards.
            self.db.execute("ALTER TABLE bills ADD COLUMN card_auto INTEGER NOT NULL DEFAULT 0")
        # Reminders put off for a while, each person's own. The reminders themselves are worked out, not
        # stored: `ref` names one (see _with_refs), and one whose account goes takes this with it.
        self.db.execute("CREATE TABLE IF NOT EXISTS snoozes (user_id INTEGER NOT NULL, ref TEXT NOT NULL, "
                        "account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, "
                        "until TEXT NOT NULL, PRIMARY KEY(user_id, ref))")
        if "x_pair" not in cols("bills"):
            # A scheduled transfer between environments kept as two halves, one in each: the money
            # leaving ('out') and arriving ('in'). Both carry the same x_link_id and this same mark.
            # Empty: kept on one side only (a card's own payment, one kept with a shared account,
            # one from before halves).
            self.db.execute("ALTER TABLE bills ADD COLUMN x_pair TEXT")
        if "gone_transfer" not in cols("transactions"):
            # The other half of a transfer whose partner is gone (its account deleted, or the
            # connection between environments ended): where the money went, so the entry still
            # reads "Transfer to <account> (deleted)" or "Transfer to <account> (<environment>)".
            self.db.execute("ALTER TABLE transactions ADD COLUMN gone_transfer TEXT")
        # Paystubs: a paycheck's earnings, taxes and deductions (see paystubs.py); its
        # entries are one group in the account the pay went into.
        self.db.execute("CREATE TABLE IF NOT EXISTS paystubs (group_id INTEGER PRIMARY KEY, "
                        "account_id INTEGER NOT NULL, employer TEXT NOT NULL DEFAULT '', date TEXT NOT NULL, "
                        "gross INTEGER NOT NULL, net INTEGER NOT NULL, net_category_id INTEGER, "
                        "lines TEXT NOT NULL DEFAULT '{}', bill_id INTEGER)")
        # Receipts and other files kept with entries (see attachments.py).
        from . import attachments
        attachments.migrate(self.db)
        # Paychecks: a scheduled deposit can be a paycheck; an entry recorded with only its
        # take-home pay is one (1, or 2 once marked complete as is); a paystub can be marked
        # complete as is too. See paystubs.paychecks().
        if "paycheck" not in cols("bills"):
            self.db.execute("ALTER TABLE bills ADD COLUMN paycheck INTEGER NOT NULL DEFAULT 0")
        if "paycheck" not in cols("transactions"):
            self.db.execute("ALTER TABLE transactions ADD COLUMN paycheck INTEGER")
        if "complete" not in cols("paystubs"):
            self.db.execute("ALTER TABLE paystubs ADD COLUMN complete INTEGER NOT NULL DEFAULT 0")
        # Currencies: each account's own (see currencies.py); a scheduled transfer between two
        # currencies can say what usually arrives.
        if "currency" not in cols("accounts"):
            self.db.execute("ALTER TABLE accounts ADD COLUMN currency TEXT NOT NULL DEFAULT 'USD'")
        if "received" not in cols("bills"):
            self.db.execute("ALTER TABLE bills ADD COLUMN received INTEGER")
        # A deposit into more than one account (a paycheck split by direct deposit): each other
        # account has its own scheduled deposit, with its own amount (set or averaged), kept on
        # the same dates as the main one and entered with it (split_of: the main one).
        if "split_of" not in cols("bills"):
            self.db.execute("ALTER TABLE bills ADD COLUMN split_of INTEGER REFERENCES bills(id) ON DELETE CASCADE")
        # Where a bill is paid online (optional): Bills & Deposits links to it.
        if "pay_url" not in cols("bills"):
            self.db.execute("ALTER TABLE bills ADD COLUMN pay_url TEXT")
        # A category's name in each language (see category_names()).
        self.db.execute("CREATE TABLE IF NOT EXISTS category_names (category_id INTEGER NOT NULL "
                        "REFERENCES categories(id) ON DELETE CASCADE, lang TEXT NOT NULL, name TEXT NOT NULL, "
                        "PRIMARY KEY (category_id, lang))")
        self.db.execute("CREATE TABLE IF NOT EXISTS bill_history (id INTEGER PRIMARY KEY, "
                        "bill_id INTEGER NOT NULL REFERENCES bills(id) ON DELETE CASCADE, "
                        "date TEXT NOT NULL, amount INTEGER NOT NULL, transaction_id INTEGER)")
        # Which occurrence each entry was for (its scheduled date, as it was when entered), so
        # deleting or moving the entry can make that occurrence due again. Every way of entering
        # one records it before the schedule moves on, so the bill's next date is that occurrence.
        if "occurrence" not in cols("bill_history"):
            self.db.execute("ALTER TABLE bill_history ADD COLUMN occurrence TEXT")
        self.db.execute("CREATE TRIGGER IF NOT EXISTS bill_history_occurrence AFTER INSERT ON bill_history "
                        "WHEN NEW.occurrence IS NULL BEGIN UPDATE bill_history SET occurrence="
                        "(SELECT next_date FROM bills WHERE id=NEW.bill_id) WHERE id=NEW.id; END")
        # ...and the account it was entered into: an occurrence can go to another account than the
        # item's own this once (Mike: a paycheck deposited to Savings one month), and it's moving
        # the entry off *that* account that makes it no longer entered.
        if "account_id" not in cols("bill_history"):
            self.db.execute("ALTER TABLE bill_history ADD COLUMN account_id INTEGER")
        self.db.execute("CREATE TRIGGER IF NOT EXISTS bill_history_account AFTER INSERT ON bill_history "
                        "WHEN NEW.account_id IS NULL AND NEW.transaction_id IS NOT NULL BEGIN UPDATE bill_history "
                        "SET account_id=(SELECT account_id FROM transactions WHERE id=NEW.transaction_id) "
                        "WHERE id=NEW.id; END")
        self.db.execute("CREATE INDEX IF NOT EXISTS bill_history_tx ON bill_history(transaction_id)")
        # Split memory (Package E): the categories a bill or deposit was last split into when
        # entered (JSON list of category ids), offered again next time with blank amounts.
        if "split_cats" not in cols("bills"):
            self.db.execute("ALTER TABLE bills ADD COLUMN split_cats TEXT NOT NULL DEFAULT '[]'")
        # Paid with no entry of ours behind it: marked paid on a reminder-only bill, or its entry went
        # with a deleted account. It counts for averages, never as money moved here.
        if "by_hand" not in cols("bill_history"):
            self.db.execute("ALTER TABLE bill_history ADD COLUMN by_hand INTEGER NOT NULL DEFAULT 0")
        # The escrow a loan payment marked paid put into its account, beside the principal (transaction_id):
        # the two are taken back together.
        if "escrow_tx_id" not in cols("bill_history"):
            self.db.execute("ALTER TABLE bill_history ADD COLUMN escrow_tx_id INTEGER REFERENCES transactions(id) ON DELETE SET NULL")
        self._bills_without_account()
        # Entries deleted before this was kept in step leave rows behind: they go now, and the
        # occurrence they stood for is due again when nothing was entered after it.
        orphans = self.q("SELECT h.* FROM bill_history h LEFT JOIN transactions x ON x.id=h.transaction_id "
                         "WHERE h.transaction_id IS NOT NULL AND x.id IS NULL")
        if orphans:
            self._unrecord(orphans)
        # Value accounts hold snapshots (Package I, finding 41): a value entry states what the account
        # was worth on its date (value_cents; its amount is 0). Entries written under the old model
        # held the difference from the balance before them: each becomes the snapshot of the balance
        # in effect at its place in the register, so nothing reads differently after the upgrade.
        if "value_cents" not in cols("transactions"):
            self.db.execute("ALTER TABLE transactions ADD COLUMN value_cents INTEGER")
            self._values_to_snapshots()
            self._commit()
        # Balance checkpoints (checking, savings and cash): an entry stating the balance the bank
        # shows at its place in the register. It has no amount (0) and anchors the balance like a
        # value snapshot (value_cents); `checkpoint` tells it apart.
        if "checkpoint" not in cols("transactions"):
            self.db.execute("ALTER TABLE transactions ADD COLUMN checkpoint INTEGER NOT NULL DEFAULT 0")
            self._commit()
        # What a loan opened with, when it was made with its purchase (JSON: the cost, its fees, the
        # money put down, a balance rolled in), and which part of that an entry is (see loans.buy).
        if "purchase" not in cols("loans"):
            self.db.execute("ALTER TABLE loans ADD COLUMN purchase TEXT")
        if "part" not in cols("transactions"):
            self.db.execute("ALTER TABLE transactions ADD COLUMN part TEXT")
        # Sales of physical assets, each one record (see sales.py): its entries carry its number.
        self.db.execute("CREATE TABLE IF NOT EXISTS sales (id INTEGER PRIMARY KEY, "
                        "asset_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, date TEXT NOT NULL, "
                        "price INTEGER NOT NULL, new_asset_id INTEGER, new_loan_id INTEGER, data TEXT NOT NULL)")
        if "sale_id" not in cols("transactions"):
            self.db.execute("ALTER TABLE transactions ADD COLUMN sale_id INTEGER")
        self.db.execute("CREATE INDEX IF NOT EXISTS tx_sale ON transactions(sale_id)")
        # The Promotional Balances Tracker (Tools, Package F part 1): its own typed notebook, kept
        # with this environment's data (and its backups). A section is a typed name or a card here
        # (account_id; its name is kept too, for when the card is gone). Nothing in it is derived
        # from, or written to, any account, register or schedule.
        self.db.execute("CREATE TABLE IF NOT EXISTS promo_sections (id INTEGER PRIMARY KEY, name TEXT NOT NULL DEFAULT '', "
                        "account_id INTEGER, seq INTEGER NOT NULL DEFAULT 0)")
        self.db.execute("CREATE TABLE IF NOT EXISTS promos (id INTEGER PRIMARY KEY, "
                        "section_id INTEGER NOT NULL REFERENCES promo_sections(id) ON DELETE CASCADE, "
                        "name TEXT NOT NULL, balance INTEGER NOT NULL, balance_date TEXT NOT NULL, end_date TEXT NOT NULL)")
        # Times are stored in UTC (rule 127): stamps written before on the install's clock are
        # converted once, so each still reads at the same instant.
        from . import timez
        timez.migrate(self.db, lambda: self.get_setting(timez.DONE_KEY),
                      lambda: self.set_setting(timez.DONE_KEY, True))

    def _bills_without_account(self):
        """Files from before a bill could have no paying account: the table is made again without that
        rule, every other column, index and row as it was. SQLite can't change it in place, and
        dropping the old table with foreign keys on would erase every item's history with it."""
        if not any(r[1] == "account_id" and r[3] for r in self.db.execute("PRAGMA table_info(bills)")):
            return
        self.db.commit()   # (the switches below do nothing inside a transaction)
        sql = self.q1("SELECT sql FROM sqlite_master WHERE type='table' AND name='bills'")["sql"]
        sql, named = re.subn(r'^CREATE TABLE\s+["\[`]?bills["\]`]?', "CREATE TABLE bills_new", sql, count=1)
        sql, freed = re.subn(r"\b(account_id\s+INTEGER)\s+NOT\s+NULL", r"\1", sql, count=1)
        if not (named and freed):
            raise RuntimeError("The scheduled items table isn't as expected, so it was left alone")
        extras = [r["sql"] for r in self.q("SELECT sql FROM sqlite_master WHERE tbl_name='bills' AND "
                                           "type IN ('index','trigger') AND sql IS NOT NULL")]
        count = lambda: [self.q1(f"SELECT COUNT(*) n FROM {t}")["n"] for t in ("bills", "bill_history")]
        before = count()
        self.db.execute("PRAGMA foreign_keys = OFF")
        self.db.execute("PRAGMA legacy_alter_table = ON")   # (other tables and triggers keep naming "bills")
        try:
            self.db.execute("BEGIN IMMEDIATE")
            self.db.execute(sql)
            self.db.execute("INSERT INTO bills_new SELECT * FROM bills")
            self.db.execute("DROP TABLE bills")
            self.db.execute("ALTER TABLE bills_new RENAME TO bills")
            for x in extras:
                self.db.execute(x)
            if count() != before:
                raise RuntimeError("The scheduled items didn't all come across, so nothing was changed")
            self.db.commit()
        except BaseException:
            self.db.rollback()
            raise
        finally:
            self.db.execute("PRAGMA legacy_alter_table = OFF")
            self.db.execute("PRAGMA foreign_keys = ON")

    def _values_to_snapshots(self):
        """The one-time conversion of delta "Change in Value" entries into snapshots."""
        cats = [r["id"] for r in self.q("SELECT id FROM categories WHERE name=? COLLATE NOCASE AND parent_id IS NULL",
                                         (self.VALUE_CATEGORY,))]
        if not cats:
            return
        marks = ",".join("?" * len(cats))
        accs = self.q(f"SELECT DISTINCT a.id, a.opening_balance FROM accounts a JOIN transactions t ON t.account_id=a.id "
                      f"WHERE a.type IN ({','.join('?' * len(self.VALUE_TYPES))}) AND t.category_id IN ({marks}) "
                      f"AND t.value_cents IS NULL", list(self.VALUE_TYPES) + cats)
        for a in accs:
            running = a["opening_balance"]
            for r in self.q("SELECT id, amount, category_id, transfer_id, group_id FROM transactions WHERE account_id=? "
                            "ORDER BY date, seq, id", (a["id"],)):
                running += r["amount"]
                if r["category_id"] in cats and not r["transfer_id"] and not r["group_id"]:
                    self.db.execute("UPDATE transactions SET value_cents=?, amount=0 WHERE id=?", (running, r["id"]))

    def close(self):
        with self.lock:
            self.db.close()

    def reopen(self):
        with self.lock:
            self._open()

    def snapshot_bytes(self):
        """A consistent copy of the whole money file."""
        with self.lock:
            # Every change is finished before the lock is let go, so one still open here
            # was left behind by mistake: finish it, or the copy below waits for it forever.
            if self.db.in_transaction:
                self.db.commit()
            return db_bytes(self.db)

    # ----- one change made of several steps (audit card 13) ------------------------------------
    # A change made of several steps (re-entering a statement, entering a scheduled item, saving one,
    # changing a split entry's amount) is one transaction: everything is written, or nothing is. Inside
    # atomic(), the steps it's made of (save_transaction, delete_transaction...) don't commit on their
    # own; a refusal anywhere rolls the whole change back, so nothing is left for a later commit to
    # carry in. Their change-history rows wait for the commit, and go with a rollback. Outside it,
    # each step commits as it always has.
    @contextlib.contextmanager
    def atomic(self):
        with self.lock:
            outer = self._depth == 0
            if outer and self.db.in_transaction:
                self.db.commit()   # (something finished before this began is kept: only this change is undone)
            self._depth += 1
            try:
                yield
            except BaseException:
                self._depth -= 1
                if outer:
                    self.db.rollback()
                    self._held_log = []
                raise
            self._depth -= 1
            if outer:
                self.db.commit()
                held, self._held_log = self._held_log, []
                for args in held:
                    self._log_row(*args)

    def _commit(self):
        """Commit, unless inside atomic() (which commits, or rolls back, the whole change)."""
        if not self._depth:
            self.db.commit()

    def changed(self):
        now = time.time()
        if self.dirty_since is None:
            self.dirty_since = now
        self.last_change = now
        # Sample data someone has added to or changed isn't only sample data any more (audit card 33):
        # Start fresh then says everything goes, and asks for the environment's name.
        if self.get_setting("sample_untouched"):
            self.set_setting("sample_untouched", False)

    def sample_state(self):
        """None: not the sample. "untouched": the made-up data as it was loaded. "changed": someone added
        to it or changed it (or it was loaded before this was kept track of, so nobody can tell)."""
        if not self.get_setting("sample_data"):
            return None
        return "untouched" if self.get_setting("sample_untouched") else "changed"

    # One connection is shared by the web server's threads, so reads take the same
    # lock as writes (two at once can fail with "bad parameter or other API misuse").
    def q(self, sql, args=()):
        with self.lock:
            return [dict(r) for r in self.db.execute(sql, args).fetchall()]

    def q1(self, sql, args=()):
        with self.lock:
            r = self.db.execute(sql, args).fetchone()
            return dict(r) if r else None

    # ----- settings ----------------------------------------------------
    def get_setting(self, key, default=None):
        r = self.q1("SELECT value FROM settings WHERE key=?", (key,))
        return json.loads(r["value"]) if r else default

    def set_setting(self, key, value):
        with self.lock:
            self.db.execute("INSERT INTO settings(key,value) VALUES(?,?) "
                            "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                            (key, json.dumps(value)))
            self._commit()

    def backup_settings(self):
        s = dict(DEFAULT_BACKUP)
        s.update(self.get_setting("backup", {}) or {})
        return s

    # ----- categories ---------------------------------------------------
    def _seed_categories(self):
        def add(name, kind, tax, budget, parent=None):
            cur = self.db.execute(
                "INSERT INTO categories(name,parent_id,kind,tax_related,in_budget) VALUES(?,?,?,?,?)",
                (name, parent, kind, int(tax), int(budget)))
            return cur.lastrowid
        for kind, table in (("income", defaults.INCOME_CATEGORIES),
                            ("expense", defaults.EXPENSE_CATEGORIES)):
            for name, tax, budget, subs in table:
                pid = add(name, kind, tax, budget)
                for sname, stax, sbudget in subs:
                    add(sname, kind, stax, sbudget, pid)
        add(defaults.NOT_AN_EXPENSE, "none", False, False)

    # A category is one category whatever language people use; it can have a name in each
    # language (category_names), shown instead of its own name to people using that language.
    NAME_LANGS = ("en", "fr", "es", "pt")

    def category_names(self):
        """Category id -> {language: name}."""
        out = {}
        for r in self.q("SELECT category_id, lang, name FROM category_names"):
            out.setdefault(r["category_id"], {})[r["lang"]] = r["name"]
        return out

    def _set_category_names(self, cid, names):
        for lang in self.NAME_LANGS:
            if lang not in names:
                continue
            v = str(names.get(lang) or "").strip()[:200]
            if v:
                self.db.execute("INSERT INTO category_names(category_id,lang,name) VALUES(?,?,?) "
                                "ON CONFLICT(category_id,lang) DO UPDATE SET name=excluded.name", (cid, lang, v))
            else:
                self.db.execute("DELETE FROM category_names WHERE category_id=? AND lang=?", (cid, lang))

    def _add_new_categories(self):
        """Once per file and group: the categories added after the first release (defaults.
        ADDED_CATEGORIES), with their names in each language. A new main category is added
        unless one of that name is there; subcategories go under their main category when it's
        still there. One already there (or a main category renamed or deleted) is left be."""
        from .category_names import NAMES
        named = bool(self.get_setting("category_names_v1"))
        for version, parent, new_parent, subs in defaults.ADDED_CATEGORIES:
            if self.get_setting(version):
                continue
            p = self.q1("SELECT * FROM categories WHERE name=? COLLATE NOCASE AND parent_id IS NULL", (parent,))
            if not p and new_parent:
                pid = self.db.execute(
                    "INSERT INTO categories(name,parent_id,kind,tax_related,in_budget) VALUES(?,?,?,?,?)",
                    (parent, None, "expense", int(new_parent[0]), int(new_parent[1]))).lastrowid
                if named:
                    self._set_category_names(pid, NAMES.get(parent) or {})
                p = self.q1("SELECT * FROM categories WHERE id=?", (pid,))
            if p and p["kind"] == "expense":
                have = {r["name"].lower() for r in self.q("SELECT name FROM categories WHERE parent_id=?", (p["id"],))}
                for name, tax, budget in subs:
                    if name.lower() in have:
                        continue
                    cid = self.db.execute(
                        "INSERT INTO categories(name,parent_id,kind,tax_related,in_budget) VALUES(?,?,?,?,?)",
                        (name, p["id"], "expense", int(tax), int(budget))).lastrowid
                    if named:
                        self._set_category_names(cid, NAMES.get(f"{parent} : {name}") or {})
            self.db.execute("INSERT INTO settings(key,value) VALUES(?,'true') "
                            "ON CONFLICT(key) DO UPDATE SET value=excluded.value", (version,))
        self._commit()

    def _name_starting_categories(self):
        """Give the starting categories (still named as they started) their French, Spanish and
        Portuguese names, once; a name already set by someone is left as it is."""
        if self.get_setting("category_names_v1"):
            return
        from .category_names import NAMES
        cats = {r["id"]: r for r in self.q("SELECT id, name, parent_id FROM categories")}
        have = {(r["category_id"], r["lang"]) for r in self.q("SELECT category_id, lang FROM category_names")}
        for c in cats.values():
            p = cats.get(c["parent_id"]) if c["parent_id"] else None
            key = f"{p['name']} : {c['name']}" if p else c["name"]
            for lang, name in (NAMES.get(key) or {}).items():
                if (c["id"], lang) not in have:
                    self.db.execute("INSERT INTO category_names(category_id,lang,name) VALUES(?,?,?)",
                                    (c["id"], lang, name))
        self.db.execute("INSERT INTO settings(key,value) VALUES('category_names_v1','true') "
                        "ON CONFLICT(key) DO UPDATE SET value=excluded.value")
        self._commit()

    def categories(self):
        rows = self.q("SELECT c.*, p.name AS parent_name FROM categories c "
                      "LEFT JOIN categories p ON p.id=c.parent_id")
        names = self.category_names()
        for r in rows:
            r["full_name"] = f"{r['parent_name']} : {r['name']}" if r["parent_name"] else r["name"]
            r["names"] = names.get(r["id"], {})
            r["used"] = 0
        used = {r["category_id"]: r["n"] for r in self.q(
            "SELECT category_id, COUNT(*) n FROM transactions GROUP BY category_id")}
        for r in rows:
            r["used"] = used.get(r["id"], 0)
        order = {"income": 0, "expense": 1, "none": 2}
        rows.sort(key=lambda r: (order.get(r["kind"], 3),
                                 (r["parent_name"] or r["name"]).lower(),
                                 r["parent_id"] is not None, r["name"].lower()))
        return rows

    def save_category(self, data, cid=None):
        name = (data.get("name") or "").strip()
        if not name:
            raise ApiError("A category needs a name")
        parent = data.get("parent_id") or None
        with self.lock:
            if parent:
                p = self.q1("SELECT * FROM categories WHERE id=?", (parent,))
                if not p or p["parent_id"]:
                    raise ApiError("Subcategories can only go under a main category")
                kind = p["kind"]
            else:
                kind = data.get("kind") or "expense"
                if kind not in ("income", "expense"):
                    raise ApiError("kind must be income or expense")
            vals = (name, parent, kind, int(bool(data.get("tax_related"))),
                    int(bool(data.get("in_budget"))))
            if cid:
                self.db.execute("UPDATE categories SET name=?,parent_id=?,kind=?,tax_related=?,in_budget=? "
                                "WHERE id=?", vals + (cid,))
            else:
                cid = self.db.execute("INSERT INTO categories(name,parent_id,kind,tax_related,in_budget) "
                                      "VALUES(?,?,?,?,?)", vals).lastrowid
            if isinstance(data.get("names"), dict):
                self._set_category_names(cid, data["names"])
            self._commit()
            self.changed()
        return cid

    def delete_category(self, cid):
        with self.lock:
            self.db.execute("DELETE FROM categories WHERE id=?", (cid,))
            self._commit()
            self.changed()

    # ----- accounts -----------------------------------------------------
    def accounts(self, include_closed=True):
        # balance: the register's (every entry, any date). cleared_balance and balance_today
        # are figures for now: entries dated after today don't count in them yet.
        t = today().isoformat()
        rows = self.q("SELECT a.*, "
                      "a.opening_balance + COALESCE((SELECT SUM(amount) FROM transactions t "
                      "  WHERE t.account_id=a.id),0) AS balance, "
                      "a.opening_balance + COALESCE((SELECT SUM(amount) FROM transactions t "
                      "  WHERE t.account_id=a.id AND t.status!='' AND t.date<=?),0) AS cleared_balance, "
                      "(CASE WHEN a.opening_date<=? THEN a.opening_balance ELSE 0 END) + COALESCE((SELECT SUM(amount) "
                      "  FROM transactions t WHERE t.account_id=a.id AND t.date<=?),0) AS balance_today, "
                      "(SELECT COUNT(*) FROM transactions t WHERE t.account_id=a.id) AS tx_count, "
                      "EXISTS(SELECT 1 FROM loans l WHERE l.account_id=a.id) AS has_loan, "
                      "(SELECT s.id FROM sales s WHERE s.asset_id=a.id) AS sale_id "
                      "FROM accounts a ORDER BY a.closed, a.favorite DESC, a.name COLLATE NOCASE", (t, t, t))
        snap = self._snapshot_accounts()
        for r in rows:
            r["liability"] = r["type"] in defaults.LIABILITY_TYPES
            try:
                r["details"] = json.loads(r.get("details") or "{}")
            except ValueError:
                r["details"] = {}
            r["details_only"] = self.is_details_only(r["type"], r["details"])
            r["no_money"] = r["details_only"] or self.holds_no_money(r["type"], r["details"])   # (the pickers leave these out)
            if r["id"] in snap:   # (snapshots or balance checkpoints: the balance walk, worked out now)
                r["balance"] = self.balance_walk(r["id"], None, opening=r)
                r["cleared_balance"] = self.balance_walk(r["id"], t, cleared=True, opening=r)
                r["balance_today"] = self.balance_walk(r["id"], t, opening=r)
            if r["type"] in self.VALUE_TYPES:
                r["value_date"] = self._value_as_of(r["id"], r["details"], t)
        # Linked assets: each loan or line of credit's asset, and beside each asset what's owed on it
        # and its equity (its value less that, as of today). Worked out for showing, never stored; when
        # a linked account is in another currency there's no equity figure.
        by_id = {r["id"]: r for r in rows}
        for r in rows:
            if r["type"] in self.LINKABLE:
                a = by_id.get(r["details"].get("asset_id"))
                r["asset_id"] = a["id"] if a and a["type"] == "Asset" else None
        for r in rows:
            if r["type"] == "Asset":
                linked = [x for x in rows if x.get("asset_id") == r["id"]]
                r["linked"] = [{"id": x["id"], "name": x["name"], "type": x["type"], "currency": x["currency"],
                                "balance_today": x["balance_today"], "closed": x["closed"]} for x in linked]
                same = all(x["currency"] == r["currency"] for x in linked)
                r["equity"] = (r["balance_today"] + sum(x["balance_today"] for x in linked)) if linked and same else None
        if not include_closed:
            rows = [r for r in rows if not r["closed"]]
        return rows

    def _value_as_of(self, aid, det, t):
        """The date of the value in effect today: the latest value recorded for today or earlier
        (its "Change in value" entry, or the record of a value that changed nothing). None when
        no value has been recorded on or before today."""
        dates = [x.get("date") for x in (det.get("values") or []) + [det.get("last_value") or {}]
                 if isinstance(x, dict) and x.get("date") and x["date"] <= t]
        r = self.q1("SELECT MAX(t.date) d FROM transactions t JOIN categories c ON c.id=t.category_id "
                    "WHERE t.account_id=? AND t.date<=? AND c.name=? COLLATE NOCASE AND c.parent_id IS NULL",
                    (aid, t, self.VALUE_CATEGORY))
        if r and r["d"]:
            dates.append(r["d"])
        return max(dates) if dates else None

    # Account details: all optional. Text fields are kept as typed (trimmed, bounded);
    # numbers are checked. Card fields only apply to credit cards and lines of credit.
    DETAIL_TEXT = {"institution": 120, "account_number": 40, "routing_number": 20, "website": 300,
                   "phone": 40, "contact": 300, "name_on_card": 100, "billing_address": 300}
    CARD_TYPES = ("Credit Card", "Line of Credit")
    # A card's own numbers, kept as text (a leading zero is part of them): how many digits each has. Not in
    # DETAIL_TEXT: for any other type they're never checked and never kept.
    CARD_CODES = (("security_code", 3, 4, "The security code must be 3 or 4 digits"),
                  ("card_pin", 4, 8, "The PIN must be 4 to 8 digits"))
    CARD_NETWORKS = ("Visa", "Mastercard", "American Express", "Discover", "Other")
    # Accounts whose value moves with what they hold: their value is typed in now and then
    # ("Update value"); investment and retirement accounts are reminded about monthly.
    VALUE_TYPES = ("Investment", "Retirement", "Asset")
    VALUE_REMIND_TYPES = ("Investment", "Retirement")
    VALUE_CATEGORY = "Change in Value"
    # Balance checkpoints: only checking, savings and cash accounts take them.
    CHECKPOINT_TYPES = ("Checking", "Savings", "Cash")
    # Linked assets (Package G): a loan or line of credit may point at one asset (details.asset_id,
    # in the same environment); one asset may have several (a mortgage and a HELOC, a refinance).
    # Informational only: the equity shown beside the asset; no total changes.
    ASSET_KINDS = ("property", "vehicle", "physical", "financial")
    LINKABLE = ("Loan", "Line of Credit")
    # A physical asset holds no money (Mike's ruling, 2026-12-24): value entries only, never an amount
    # entry and never either side of a transfer. A financial asset, or one whose kind was never
    # chosen, isn't one of these; nor are investment and retirement accounts.
    PHYSICAL_KINDS = ("property", "vehicle", "physical")

    @classmethod
    def holds_no_money(cls, typ, details):
        return typ == "Asset" and details.get("asset_kind") in cls.PHYSICAL_KINDS

    def refuse_physical_change(self, was, was_details, typ, details):
        """Once saved, an account never becomes a physical asset, nor stops being one (Mike's rulings, 2026-12-29
        and 12-30), by its type or its kind: its entries would be frozen, or its values left meaning nothing."""
        now = self.holds_no_money(typ, details)
        if now == self.holds_no_money(was["type"], was_details):
            return
        field = "type" if typ != was["type"] else "asset_kind"
        if now:
            raise ApiError(f"{was['name']} can't be turned into a physical asset once it's saved. If it was set up wrong, "
                           "delete it and add it again as the right kind.", field=field)
        raise ApiError(f"{was['name']} is a physical asset, and that can't change once it's saved. If it was set up wrong, "
                       "delete it and add it again as the right kind.", field=field)

    def physical_assets(self, aids):
        """The names of those of these accounts that hold no money (empty ids are ignored)."""
        ids = sorted({int(a) for a in aids if a})
        return [r["name"] for r in self.q(f"SELECT name, type, details FROM accounts WHERE id IN ({','.join('?' * len(ids))})", ids)
                if self.holds_no_money(r["type"], json.loads(r["details"] or "{}"))]

    # A credit card kept as details only (Mike's rulings, 2026-12-28): on file, with no register and no
    # balance. No money goes through it and no total counts it; a bill can pay it (one entry, in the
    # paying account) or be charged to it (a reminder). Never a line of credit.
    @staticmethod
    def is_details_only(typ, details):
        return typ == "Credit Card" and (details or {}).get("card_mode") == "details"

    def details_only_cards(self):
        """The cards kept as details only: {id: name}."""
        return {r["id"]: r["name"] for r in self.q("SELECT id, name, type, details FROM accounts WHERE type='Credit Card' "
                                                   "AND details LIKE '%card_mode%'")
                if self.is_details_only(r["type"], json.loads(r["details"] or "{}"))}

    def refuse_details_only(self, aids, field=None):
        kept = self.details_only_cards()
        for a in aids:
            if a and int(a) in kept:
                raise ApiError(f"{kept[int(a)]} is kept as details only, so it has no register. To use it here, change how "
                               "you keep it in its account details.", field=field)

    def refuse_physical(self, aids, field=None):
        """Refuse money going in, out or through an account that holds none: a physical asset, or a
        card kept as details only."""
        for name in self.physical_assets(aids):
            raise ApiError(f"{name} is a physical asset, so it holds no money. Use Update value to record what it's worth.",
                           field=field)
        self.refuse_details_only(aids, field)

    def sold(self, aid):
        """An asset's sale (its date and the asset's name); None when it isn't sold."""
        return self.q1("SELECT s.id, s.date, a.name FROM sales s JOIN accounts a ON a.id=s.asset_id WHERE a.id=?", (aid,))

    def refuse_sale(self, ids):
        """Refuse changing an entry that's part of an asset's sale on its own: the sale is one record."""
        ids = [i for i in ids if i]
        r = self.q1("SELECT a.name FROM transactions t JOIN sales s ON s.id=t.sale_id JOIN accounts a ON a.id=s.asset_id "
                    f"WHERE t.id IN ({','.join('?' * len(ids))}) LIMIT 1", ids)
        if r:
            raise ApiError(f"This entry is part of the sale of {r['name']}. Open the sale to change it.", 409)

    def refuse_sold(self, aid, date):
        """No value on or after the day an asset was sold: it's worth nothing here from then on."""
        s = self.sold(aid)
        if s and date >= s["date"]:
            raise ApiError(f"{s['name']} was sold on {s['date']}, so it has no value from that day on", field="date")

    def check_physical_kind(self, kind):
        if kind not in self.ASSET_KINDS:
            raise ApiError("Choose what kind of asset it is", field="asset_kind")

    def money_account(self, aid, currency, field=None):
        """An account money can come from or go to in a purchase or a sale: open, not a debt, not a
        physical asset, in this currency."""
        a = self.q1("SELECT id, name, type, currency, closed FROM accounts WHERE id=?", (int(aid or 0),))
        if not a or a["closed"] or a["type"] in defaults.LIABILITY_TYPES:
            raise ApiError("Choose an open account that holds money", field=field)
        self.refuse_physical([a["id"]], field)
        self.same_currency(a, currency, field)
        return a

    @staticmethod
    def same_currency(a, currency, field=None):
        if a["currency"] != currency:
            raise ApiError(f"Only an account in the same currency ({currency})", field=field)

    # What's connected to an account (Mike's ruling, 2026-12-28): the scheduled items that pay it or
    # move money into it, and its promotions in the tracker. A bill only paid FROM it isn't.
    CONNECTED = "(card_account_id=:a OR loan_account_id=:a OR to_account_id=:a)"

    def _connected_bills(self, aid):
        """The connected items as Bills & Deposits shows them (a paid-off loan's payment isn't scheduled)."""
        return [b["id"] for b in self.bills() if aid in (b["card_account_id"], b["loan_account_id"], b["to_account_id"])]

    def connected(self, aid):
        """How much is connected to an account: what closing it drops, and deleting it asks about."""
        self.account(aid)
        out = {"bills": len(self._connected_bills(aid)), "promos": len(self.promos_on(aid))}
        # What deleting it does to the items that use it as their own account, when there are any:
        # bills, transfers and loan payments become reminders, deposits go with it.
        mine = [b for b in self.bills() if b["account_id"] == aid and not b.get("x_link_id")]
        for key, kinds in (("reminders", ("bill", "transfer", "loan")), ("deposits", ("deposit",))):
            n = sum(b["kind"] in kinds for b in mine)
            if n:
                out[key] = n
        return out

    def promos_on(self, aid):
        """An account's promotions in the tracker, as they're typed."""
        return self.q("SELECT p.name, p.balance, p.balance_date, p.end_date FROM promos p JOIN promo_sections s "
                      "ON s.id=p.section_id WHERE s.account_id=? ORDER BY p.id", (aid,))

    def restore_promos(self, aid, promos):
        """Put back the promotions closing an account took out (see promos_on), when that close is taken back."""
        if promos:
            sid = self._new_promo_section(self.account(aid)["name"], aid)
            self.db.executemany("INSERT INTO promos(section_id,name,balance,balance_date,end_date) "
                                f"VALUES({sid},:name,:balance,:balance_date,:end_date)", promos)

    def _drop_connected(self, aid):
        """Stop every item connected to an account (kept inactive, so what was paid stays) and take its
        promotions out of the tracker. Part of the caller's change."""
        self.db.execute(f"UPDATE bills SET active=0 WHERE {self.CONNECTED}", {"a": aid})
        self.db.execute("DELETE FROM promos WHERE section_id IN (SELECT id FROM promo_sections WHERE account_id=?)", (aid,))
        self._prune_promo_sections()

    def _disconnect_bills(self, aid):
        """Before an account is deleted: every item connected to it, stopped or not, becomes a plain bill
        pointing at nothing. Left pointing at it, it would be erased with it, history and all."""
        self.db.execute("UPDATE bills SET kind='bill', to_account_id=NULL, card_account_id=NULL, loan_account_id=NULL, "
                        f"received=NULL WHERE {self.CONNECTED}", {"a": aid})

    def _keep_as_reminders(self, aid):
        """Before an account is deleted (Mike's ruling, 2026-12-28): the active bills, transfers and loan
        payments paid from it stay, with no paying account, so they only remind until pointed at another
        one (not a paid-off loan's payment, which isn't scheduled: see bills()). Nothing
        pays them by itself any more. What was paid is kept, for these and for any other item once
        entered there: its record lets go of the entry that goes with the account (left pointing at it,
        it would be swept away the next time the file is opened)."""
        loans = ",".join(str(b["id"]) for b in self.bills() if b["kind"] == "loan" and b["account_id"] == aid)
        self.db.execute("UPDATE bills SET account_id=NULL, auto=0, auto_enter=0 WHERE account_id=? AND active=1 "
                        f"AND (kind IN ('bill','transfer') OR id IN ({loans})) AND x_link_id IS NULL", (aid,))
        self.db.execute("UPDATE bill_history SET transaction_id=NULL, by_hand=1 WHERE transaction_id IN "
                        "(SELECT id FROM transactions WHERE account_id=?)", (aid,))

    def set_closed(self, aid, closed):
        """Close or reopen an account. Closing drops what's connected to it; reopening restores nothing."""
        with self.atomic():
            before = self._snap("accounts", aid)
            if closed:
                self._drop_connected(aid)
            self.db.execute("UPDATE accounts SET closed=? WHERE id=?", (int(bool(closed)), aid))
            self._commit()
            self.changed()
            self._log_row("account", aid, before, self._snap("accounts", aid))

    def _asset_target(self, asset_id):
        """The asset a loan or line of credit is linked to: an Asset account here."""
        try:
            asset_id = int(asset_id)
        except (TypeError, ValueError):
            raise ApiError("Choose the asset", field="asset_id")
        a = self.q1("SELECT type FROM accounts WHERE id=?", (asset_id,))
        if not a or a["type"] != "Asset":
            raise ApiError("Only an asset account in this environment can be linked", field="asset_id")
        sold = self.sold(asset_id)
        if sold:
            raise ApiError(f"{sold['name']} was sold on {sold['date']}", field="asset_id")
        return asset_id

    def link_asset(self, lid, asset_id):
        """Attach a loan or line of credit to an asset (replacing any asset it had: one each), or
        detach it (asset_id None). Only the tether changes; both accounts stay as they are."""
        r = self.q1("SELECT type FROM accounts WHERE id=?", (int(lid),))
        if not r:
            raise ApiError("No such account", 404)
        if r["type"] not in self.LINKABLE:
            raise ApiError("Only a loan or a line of credit is linked to an asset")
        if asset_id in (None, "", 0, "0"):
            self.set_details(int(lid), {}, remove=("asset_id",))
        else:
            self.set_details(int(lid), {"asset_id": self._asset_target(asset_id)})

    def _drop_asset_links(self, gone_ids):
        """Accounts deleted (or moved away): loans and lines of credit linked to them lose the link."""
        gone = {int(i) for i in gone_ids}
        for r in self.q("SELECT id, details FROM accounts WHERE type IN ('Loan','Line of Credit')"):
            det = json.loads(r["details"] or "{}")
            if det.get("asset_id") in gone:
                det.pop("asset_id")
                self.db.execute("UPDATE accounts SET details=? WHERE id=?", (json.dumps(det), r["id"]))

    def check_account(self, data):
        """Everything save_account would refuse about a new account, checked without writing (so
        two accounts made together are checked before either is written)."""
        if not (data.get("name") or "").strip():
            raise ApiError("An account needs a name", field="name")
        self.name_free(data.get("name"))
        typ = data.get("type") or "Checking"
        if typ not in defaults.ACCOUNT_TYPES:
            raise ApiError("Unknown account type", field="type")
        with about("opening_balance"):
            to_cents(data.get("opening_balance"), "Opening balance")
        with about("opening_date"):
            parse_date(data.get("opening_date") or today().isoformat(), "As of")
        self._clean_details(typ, data.get("details") or {})
        try:
            currencies.clean_code(data.get("currency"), self.money_settings()["home"])
        except ValueError as e:
            raise ApiError(str(e), field="currency")

    def save_with_asset(self, new_asset, save_other, other_name=None):
        """A loan or line of credit made together with its asset (or the asset made from a loan's
        settings): the new asset is checked, then both are written under one lock, so there's never
        one without the other. save_other(asset_id) writes (and links) the other side, named
        other_name (the two can't share a name either)."""
        asset = dict(new_asset or {}, type="Asset")
        with self.lock:
            self.check_account(asset)
            if other_name is not None and self.account_name_key(other_name) == self.account_name_key(asset.get("name")):
                raise ApiError(f'The asset and the account it goes with need names of their own: both are "{asset["name"].strip()}".',
                               field="name")
            asset_id = self.save_account(asset)
            other = save_other(asset_id)
        return asset_id, other

    DETAILS_ONLY_CARD = "Only a credit card can be kept as details only"

    # What a card's details hold for its register, its statements and its scheduled payment. While it's
    # kept as details only these stay as they were, read by nothing, for when it's tracked again.
    CARD_SETUP = ("purpose_category_id", "statement_day", "auto_pay", "pay_from_account_id", "pay_from_env_id",
                  "pay_mode", "pay_amount", "last_statement")

    def _keep_card_setup(self, d, out, prev):
        """A details-only save: the card's setup stays as stored, and new setup is refused."""
        for k in self.CARD_SETUP:
            v, was = d.get(k), prev.get(k)
            same = v == was or str(v) == str(was)
            if k == "pay_amount" and v and not same:
                with about(k):
                    same = to_cents(v) == was
            if v not in (None, "", 0, "0", False) and not same and k != "purpose_category_id":
                raise ApiError("A card kept as details only has no statements and no automatic payment to set up", field=k)
            out.pop(k, None)
            if k in prev:
                out[k] = prev[k]
        if "due_day" not in d and prev.get("due_day"):
            out["due_day"] = prev["due_day"]

    @staticmethod
    def _card_expiry(d):
        """A card's expiry (it works through the last day of that month), or {} when none is given."""
        m, y = (str(d.get(k) if d.get(k) is not None else "").strip() for k in ("expiry_month", "expiry_year"))
        if not m and not y:
            return {}
        if not m.isdigit() or not 1 <= int(m) <= 12:
            raise ApiError("The expiry month must be a month (1-12)", field="expiry_month")
        year = int(y) if y.isdigit() else 0
        year += 2000 if y and year < 100 else 0
        if not 2000 <= year <= 2099:
            raise ApiError("Enter the expiry year, like 2030", field="expiry_year")
        return {"expiry_month": int(m), "expiry_year": year}

    def _clean_details(self, typ, d, prev=None):
        """prev: the account's details as stored, for what a details-only card keeps."""
        if not isinstance(d, dict):
            raise ApiError("Account details must be an object")
        prev = prev or {}
        if self.is_details_only("Credit Card", prev) and typ == "Credit Card" and d.get("card_mode") in ("purchases", "statement"):
            # (tracked again: what was kept takes effect, unless this says otherwise)
            d = {**{k: f"{v / 100:.2f}" if k == "pay_amount" else v for k, v in prev.items()
                    if k in self.CARD_SETUP + ("due_day",)}, **d}
        out = {}
        for k, n in self.DETAIL_TEXT.items():
            v = str(d.get(k) or "").strip()
            if len(v) > n:
                raise ApiError(f"{k.replace('_', ' ').capitalize()} is too long", field=k)
            if v:
                out[k] = v
        if out.get("website"):
            out["website"] = web_address(out["website"], "website")
        if d.get("routing_number") and not re.fullmatch(r"\d{9}", out.get("routing_number", "")):
            raise ApiError("A routing number has 9 digits", field="routing_number")
        if d.get("interest_rate") not in (None, ""):
            try:
                rate = float(str(d["interest_rate"]).replace("%", ""))
            except ValueError:
                raise ApiError("Interest rate must be a number, like 4.25", field="interest_rate")
            if not 0 <= rate <= 100:
                raise ApiError("Interest rate must be between 0 and 100", field="interest_rate")
            out["interest_rate"] = rate
        if typ not in self.CARD_TYPES:
            out.pop("name_on_card", None)
            out.pop("billing_address", None)
        if typ not in defaults.LIABILITY_TYPES and d.get("hsa"):
            # A Health Savings Account: its money in and out is gathered for the tax report.
            # Who puts money in decides how it's taxed: you, after tax (you deduct it), or
            # your employer / payroll, before tax (it's on your W-2).
            out["hsa"] = True
            src = d.get("hsa_source") or "personal"
            if src not in ("personal", "employer"):
                raise ApiError("HSA contributions come from you or from your employer", field="hsa_source")
            out["hsa_source"] = src
        if typ in self.CARD_TYPES:
            # A card kept for one kind of spending (HSA-eligible, giving...): its charges and
            # statements go in that category unless another is chosen.
            pc = d.get("purpose_category_id")
            if pc not in (None, "", 0, "0"):
                try:
                    pc = int(pc)
                except (TypeError, ValueError):
                    raise ApiError("Choose a category for what the card is used for", field="purpose_category_id")
                if not self.q1("SELECT 1 FROM categories WHERE id=?", (pc,)):
                    raise ApiError("That category doesn't exist", field="purpose_category_id")
                out["purpose_category_id"] = pc
            if d.get("credit_limit") not in (None, ""):
                with about("credit_limit"):
                    out["credit_limit"] = typed_amount(d["credit_limit"], "Credit limit", "+", "A credit limit can't be negative.")
            for k, label in (("statement_day", "Statement closing day"), ("due_day", "Payment due day")):
                if d.get(k) not in (None, ""):
                    try:
                        day = int(d[k])
                    except (TypeError, ValueError):
                        raise ApiError(f"{label} must be a day of the month (1-31)", field=k)
                    if not 1 <= day <= 31:
                        raise ApiError(f"{label} must be a day of the month (1-31)", field=k)
                    out[k] = day
            out.update(self._card_expiry(d))
            for k, least, most, wrong in self.CARD_CODES:
                if d.get(k) not in (None, ""):
                    if not re.fullmatch(rf"[0-9]{{{least},{most}}}", str(d[k])):
                        raise ApiError(wrong, field=k)
                    out[k] = str(d[k])
            if d.get("card_network") not in (None, ""):
                if d["card_network"] not in self.CARD_NETWORKS:
                    raise ApiError("Choose the card network from the list", field="card_network")
                out["card_network"] = d["card_network"]
            if d.get("billing_same_as_home"):
                # (only the choice: the address is the environment owner's, read when it's shown; the card's
                # own text stays as it was, for when this is unticked)
                out["billing_same_as_home"] = True
            # How the card is kept: each purchase entered, one statement balance a month, or its details only.
            mode = d.get("card_mode") or ("purchases" if d.get("track_purchases") else "statement")
            if mode not in ("purchases", "statement", "details"):
                raise ApiError("A card is kept by purchases, by statement balance or as details only", field="card_mode")
            if mode == "details" and typ != "Credit Card":
                raise ApiError(self.DETAILS_ONLY_CARD, field="card_mode")
            out["card_mode"] = mode
            out["track_purchases"] = mode == "purchases"
            if isinstance(d.get("last_statement"), dict):
                out["last_statement"] = d["last_statement"]   # kept as MoneyThistle wrote it
            out["auto_pay"] = bool(d.get("auto_pay"))
            if mode == "details":
                self._keep_card_setup(d, out, prev)
            elif out["auto_pay"]:
                if not out.get("due_day"):
                    raise ApiError("To keep the card payment on the schedule, enter the day the payment is due", field="due_day")
                src = int(d.get("pay_from_account_id") or 0)
                # (an account in another environment: the server checks it and keeps the payment there)
                xenv = int(d.get("pay_from_env_id") or 0)
                if not src or (not xenv and not self.q1("SELECT 1 FROM accounts WHERE id=?", (src,))):
                    raise ApiError("Choose the account the card payment comes from", field="pay_from_account_id")
                if not xenv:
                    self.refuse_physical([src], "pay_from_account_id")
                out["pay_from_account_id"] = src
                if xenv:
                    out["pay_from_env_id"] = xenv
                mode = d.get("pay_mode") or "varies"
                if mode not in ("full", "fixed", "varies"):
                    raise ApiError("Payment amount must be full, fixed or varies", field="pay_mode")
                out["pay_mode"] = mode
                with about("pay_amount"):
                    amt = typed_amount(d.get("pay_amount") or 0, "Amount", "+", "A payment can't be negative.")
                if mode == "fixed" and not amt:
                    raise ApiError("Enter the amount you pay each month (or choose \"It varies\")", field="pay_amount")
                out["pay_amount"] = amt
        if typ == "Asset":
            # What kind of asset (Package G): property, vehicle, another physical thing, or financial
            # or intangible (which keeps the institution, number and rate, and may have a renewal date).
            kind = d.get("asset_kind") or ""
            if kind and kind not in self.ASSET_KINDS:
                raise ApiError("Choose what kind of asset it is", field="asset_kind")
            if kind:
                out["asset_kind"] = kind
            if d.get("renewal_date") not in (None, ""):
                out["renewal_date"] = parse_date(d["renewal_date"], "Expiry or renewal date").isoformat()
        if typ in self.LINKABLE and d.get("asset_id") not in (None, "", 0, "0"):
            out["asset_id"] = self._asset_target(d["asset_id"])
        if typ in self.VALUE_TYPES:
            # The monthly reminder to update the value: on for investments unless turned off.
            if "value_reminder" in d:
                out["value_reminder"] = bool(d.get("value_reminder"))
            if isinstance(d.get("last_value"), dict):
                out["last_value"] = d["last_value"]   # kept as MoneyThistle wrote it
            if isinstance(d.get("values"), list):
                out["values"] = d["values"]
        return out

    # ----- credit cards kept by statement balance --------------------------------
    @staticmethod
    def last_closing(day, on_or_before=None):
        """The latest statement closing date (day of month, the month's last day when
        shorter) on or before a date (default today)."""
        t = on_or_before or today()
        d = t.replace(day=min(day, calendar.monthrange(t.year, t.month)[1]))
        return d if d <= t else add_months(t.replace(day=1), -1, day)

    def _snapshot_accounts(self):
        """The accounts holding value snapshots (their balances read from them)."""
        return {r["account_id"] for r in self.q("SELECT DISTINCT account_id FROM transactions WHERE value_cents IS NOT NULL")}

    def _anchor(self, aid, date=None, exclude=None):
        """The entry a balance walk starts from at the end of `date` (None: any date): the latest
        value snapshot or balance checkpoint dated then or earlier, by its place in the register
        (date, then its order within the day). None: there is none."""
        ex = " AND id<>?" if exclude else ""
        return self.q1("SELECT id, date, seq, value_cents, checkpoint FROM transactions WHERE account_id=? AND "
                       "value_cents IS NOT NULL AND date<=?" + ex + " ORDER BY date DESC, seq DESC, id DESC LIMIT 1",
                       (aid, date or "9999-12-31") + ((exclude,) if exclude else ()))

    def balance_walk(self, aid, date=None, cleared=False, opening=None, exclude=None, reconciled=False):
        """The one balance walk (every screen that shows a balance of an account holding value
        snapshots or balance checkpoints reads it here: Home, Accounts, the register's Balance and
        Cleared, Reports, Looking ahead, balancing an account). An account's balance at the end of
        `date` (None: every entry, any date): the figure of the latest anchor dated then or earlier
        (a value snapshot, Package I, or a balance checkpoint; two on one day: the later in the
        day's order), plus what came in or went out after it in the register. Entries before the
        anchor still show and count in reports; they just don't reach the balance past it. No
        anchor yet: the opening balance and the entries, as for any account. Nothing here is
        stored: it's worked out each time it's shown. `cleared`: only cleared entries after the
        anchor count (the cleared balance); `reconciled`: only reconciled ones; `exclude`: as if
        that entry weren't there (what deleting it would leave)."""
        a = opening or self.q1("SELECT opening_balance, opening_date FROM accounts WHERE id=?", (aid,))
        d = date or "9999-12-31"
        st = " AND status='R'" if reconciled else (" AND status!=''" if cleared else "")
        ex, exa = (" AND id<>?", (exclude,)) if exclude else ("", ())
        s = self._anchor(aid, d, exclude)
        if s:
            return s["value_cents"] + self.q1(
                "SELECT COALESCE(SUM(amount),0) s FROM transactions WHERE account_id=? AND value_cents IS NULL AND date<=? "
                "AND (date>? OR (date=? AND (seq>? OR (seq=? AND id>?))))" + st + ex,
                (aid, d, s["date"], s["date"], s["seq"], s["seq"], s["id"]) + exa)["s"]
        start = a["opening_balance"] if (date is None or a["opening_date"] <= d) else 0
        return start + self.q1("SELECT COALESCE(SUM(amount),0) s FROM transactions WHERE account_id=? "
                               "AND value_cents IS NULL AND date<=?" + st + ex, (aid, d) + exa)["s"]

    value_balance = balance_walk   # (its name from Package I)

    def balance_on(self, aid, date):
        """An account's balance at the end of a day."""
        a = self.q1("SELECT opening_balance, opening_date FROM accounts WHERE id=?", (aid,))
        if not a:
            raise ApiError("No such account", 404)
        if self.q1("SELECT 1 FROM transactions WHERE account_id=? AND value_cents IS NOT NULL LIMIT 1", (aid,)):
            return self.balance_walk(aid, date, opening=a)
        start = a["opening_balance"] if a["opening_date"] <= date else 0
        return start + self.q1("SELECT COALESCE(SUM(amount),0) s FROM transactions WHERE account_id=? AND date<=?",
                               (aid, date))["s"]

    def before_opening(self, aid, date):
        """Whether a date comes before the account's opening date: its opening balance (as of
        that date) already covers everything up to then."""
        a = self.q1("SELECT opening_date FROM accounts WHERE id=?", (aid,))
        return bool(a and a["opening_date"] and date < a["opening_date"])

    def refuse_before_opening(self, aids, date):
        """No entry dated before its account's opening date (audit card 14): the opening balance
        already covers everything up to then, so it would count twice. Every entry is saved through
        here (a transfer checks both accounts; imports show it in their preview)."""
        for aid in aids:
            a = self.q1("SELECT name, opening_date FROM accounts WHERE id=?", (aid,))
            if a and a["opening_date"] and date < a["opening_date"]:
                raise ApiError(f"{a['name']} opened on {a['opening_date']}: its opening balance already covers "
                               "everything up to that date, so an entry can't be dated before it.", field="date")

    def _statement_entry(self, aid, last, d):
        """The lines of the statement entry already entered for date d (a split one: all its
        lines), or []. An earlier statement than the card's current one isn't kept in its details
        (audit card 28): its entry is known by what enter_statement wrote in it, when it's still one
        plain, unlocked entry."""
        if last.get("date") and last["date"] > d:
            return self.q("SELECT id, status FROM transactions WHERE account_id=? AND date=? AND payee LIKE '% statement' "
                          "AND memo LIKE 'Statement balance%' AND group_id IS NULL AND transfer_id IS NULL AND status=''", (aid, d))
        if not (last.get("date") == d and last.get("tid")):
            return []
        r = self.q1("SELECT id, group_id FROM transactions WHERE id=? AND account_id=?", (last["tid"], aid))
        if not r:
            return []
        return self.q("SELECT id, status FROM transactions WHERE group_id=?", (r["group_id"],)) if r["group_id"] \
            else self.q("SELECT id, status FROM transactions WHERE id=?", (r["id"],))

    @staticmethod
    def _stated(balance, in_favor, field="New balance on the statement"):
        """A statement balance as typed: a value, never a sign (Package I, findings 47/49). It's owed
        (what the card owes), or with `in_favor` a credit in the person's favor (negative here)."""
        # (finding 76: owed is the field's direction; a credit in the person's favor is chosen, not typed)
        v = typed_amount(balance, field, None if in_favor else "+",
                         "A statement balance is what the card owes: for a credit in your favor, choose In my favor.")
        return -v if in_favor else v

    def statement_preview(self, aid, date, balance, pay_date=None, in_favor=False):
        """What a statement entry would be: its amount (cents, signed as entered in the card), and
        whether it can be split by category (a card kept by statement balance, with new charges:
        a negative entry, where payments and refunds outweigh them, isn't split). A statement
        already entered for that date comes back with its split, for review."""
        self.refuse_details_only([aid])
        acc = self.account(aid)
        det = acc["details"] or {}
        if not date and pay_date:   # (with a scheduled payment: its statement's closing day, as entering it does)
            pd = parse_date(pay_date, "Date")
            date = (self.last_closing(det["statement_day"], pd) if det.get("statement_day") else pd).isoformat()
        d = parse_date(date, "Statement date").isoformat()
        owed = self._stated(balance, in_favor) if balance not in (None, "") else None
        last = det.get("last_statement") or {}
        lines = self._statement_entry(aid, last, d)
        # (what the card owed that day without the entry this would replace)
        old = sum(r["amount"] for r in self.q(f"SELECT amount FROM transactions WHERE id IN ({','.join('?' * len(lines))})",
                                              [r["id"] for r in lines])) if lines else 0
        change = None
        if owed is not None:
            change = 0 if self.before_opening(aid, d) else -owed - (self.balance_on(aid, d) - old)
        statement_mode = self.card_statement_fields(dict(acc, balance=0))["card_mode"] == "statement"
        return {"date": d, "entry": change, "split_offered": bool(statement_mode and change is not None and change < 0),
                "default_category_id": det.get("purpose_category_id"),
                "previous": last if last.get("date") == d else None}

    def enter_statement(self, aid, date, balance, category_id=None, split=None, in_favor=False,
                        label="New balance on the statement"):
        """For a card kept by statement balance: one entry on the statement date that
        makes the card owe exactly the statement balance on that day (the purchases in
        one line). Entering it again for the same date replaces it. Returns the entry
        id (None when the card already owed exactly that). A statement states a balance;
        it isn't a charge: one dated before the card's opening date is kept as the last
        statement but changes nothing, since the opening balance already covers that day.
        `category_id`: the purchases' category; left out (None), the card's own ("What is this
        card used for?"), and with neither, no category. `split`: parts carved out of the entry
        by category (see carve; the rest stays in that category), for a card kept by statement
        balance whose entry is new charges; the lines always total the entry.
        The card's current statement (what the tracker and what's left to pay read) is the latest-dated
        one: an earlier one entered after it records its entry and changes nothing else (audit card 28).
        `label`: the balance box's label on the screen it came from, for a refusal."""
        acc = self.account(aid)
        if acc["type"] not in self.CARD_TYPES:
            raise ApiError("Statement balances are for credit cards and lines of credit")
        self.refuse_details_only([aid])
        d = parse_date(date, "Statement date").isoformat()
        # A value, never signed: what the card owes, or with `in_favor` (the statement shows a credit)
        # what it holds in the person's favor; either way the card lands on exactly the stated balance.
        owed = self._stated(balance, in_favor, label)   # what the card owes (a credit is negative)
        det = dict(acc["details"])
        if category_id is None:
            category_id = det.get("purpose_category_id")
        split = [x for x in (split or []) if isinstance(x, dict) and x.get("amount") not in (None, "")]
        if split and self.card_statement_fields(dict(acc, balance=0))["card_mode"] != "statement":
            raise ApiError("A statement is split by category only for a card kept by statement balance", field="split")
        with self.atomic():
            last = det.get("last_statement") or {}
            # (a later statement whose entry was since deleted, or given another date, isn't one any more:
            # it gives way. Looked up before anything is written: a deleted entry's id can be used again.)
            later = (last.get("date") or "") > d and (not last.get("tid") or self.q1(
                "SELECT 1 FROM transactions WHERE id=? AND account_id=? AND date=?", (last["tid"], aid, last["date"])))
            old = self._statement_entry(aid, last, d)
            if old:
                st = next((r["status"] for r in old if r["status"] in self.LOCKED), "")
                if st:   # (a validated statement entry isn't silently replaced)
                    raise self._locked_error(st, f"The statement entry already entered for {d}")
            # (its later statements are worked out again below: a locked one refuses this too)
            after = [] if self.before_opening(aid, d) else self._later_statements(aid, last, d)
            for on, _, lines in after:
                st = next((x["status"] for x in lines if x["status"] in self.LOCKED), "")
                if st:
                    raise self._locked_error(st, f"The statement entry already entered for {on}")
            # Checked before anything is written (audit card 13): the entry it will be, without the
            # one it replaces (as the preview works it out), and its split.
            was = sum(r["amount"] for r in self.q(f"SELECT amount FROM transactions WHERE id IN "
                                                    f"({','.join('?' * len(old))})", [r["id"] for r in old])) if old else 0
            ahead = 0 if self.before_opening(aid, d) else -owed - (self.balance_on(aid, d) - was)
            if split and ahead < 0:
                self.carve(-ahead, int(category_id) if category_id else None, split)
            for r in old:
                self.delete_transaction(r["id"])
            change = 0 if self.before_opening(aid, d) else -owed - self.balance_on(aid, d)
            tid = None
            kept = []
            if change:
                tx = {"account_id": aid, "date": d, "payee": f"{acc['name']} statement",
                      "memo": f"Statement balance {abs(owed) / 100:,.2f}" + (" in my favor" if owed < 0 else "")}
                if split and change < 0:
                    lines = self.carve(-change, int(category_id) if category_id else None, split)
                    tid = self._enter_lines(tx, lines, -1)
                    kept = [{"category_id": int(x.get("category_id") or 0) or None, "amount": x.get("amount")} for x in split]
                else:   # (payments and refunds outweighing the charges: one line, never split)
                    tid = self.save_transaction(dict(tx, amount_cents=change, category_id=category_id or None))
            if not later:
                det["last_statement"] = {"date": d, "balance": owed, "tid": tid, "split": kept,
                                         "category_id": int(category_id) if category_id else None}
                self.db.execute("UPDATE accounts SET details=? WHERE id=?", (json.dumps(det), aid))
            for on, stated, lines in after:
                self._restate(aid, last, on, stated, lines)
            self.changed()
        return tid

    def _later_statements(self, aid, last, d):
        """The card's statement entries dated after `d`, oldest first: (date, what the card owed, its
        lines). The current one is known by the card's details, an earlier one by what
        enter_statement wrote in it; one given another date isn't a statement any more."""
        out = []
        for r in self.q("SELECT MIN(id) id, date FROM transactions WHERE account_id=? AND date>? AND transfer_id IS NULL "
                        "AND (id=? OR (payee LIKE '% statement' AND memo LIKE 'Statement balance%')) "
                        "GROUP BY COALESCE(group_id, -id) ORDER BY date, 1", (aid, d, last.get("tid") or 0)):
            lines = self._entry_lines(r["id"])
            if last.get("tid") in [x["id"] for x in lines]:
                if r["date"] == last.get("date"):
                    out.append((r["date"], last["balance"], lines))
                continue
            m = re.match(r"Statement balance ([\d,]+\.\d\d)( in my favor)?$", lines[0]["memo"] or "")
            if m:
                owed = int(re.sub(r"\D", "", m[1]))
                out.append((r["date"], -owed if m[2] else owed, lines))
        return out

    def _restate(self, aid, last, d, stated, lines):
        """An earlier statement went in before this one: its entry's amount is worked out again, so
        the card still owes what it states on its date. A split one takes the difference on its
        remainder line (its parts stay as they were typed)."""
        diff = -stated - self.balance_on(aid, d)
        if not diff:
            return
        current = last.get("tid") in [x["id"] for x in lines]
        cat = last.get("category_id") if current else (self.account(aid)["details"] or {}).get("purpose_category_id")
        rest = next((x for x in lines if x["category_id"] == cat), None)
        if not rest and not (current and last.get("split")):
            rest = lines[0]   # (the remainder line is written first: see carve)
        if rest:
            self._rewrite_line(rest["id"], amount=rest["amount"] + diff)
            return
        # (its parts took the whole entry: the difference is what's left over for the remainder line)
        top = lines[0]
        gid = top["group_id"] or self.q1("SELECT COALESCE(MAX(group_id),0)+1 AS g FROM transactions")["g"]
        nid = self.save_transaction({"account_id": aid, "date": d, "payee": top["payee"], "number": top["number"],
                                     "memo": top["memo"], "category_id": cat, "amount_cents": diff})
        for i in [nid] + ([] if top["group_id"] else [top["id"]]):
            self._rewrite_line(i, group_id=gid)

    def _value_category(self):
        """Where changes in an investment's value go: "Change in Value", neither income nor
        spending (budgets and spending reports leave it out), made the first time it's needed."""
        r = self.q1("SELECT id FROM categories WHERE name=? COLLATE NOCASE AND parent_id IS NULL AND kind='none'",
                    (self.VALUE_CATEGORY,))
        if r:
            return r["id"]
        from .category_names import NAMES
        cid = self.db.execute("INSERT INTO categories(name,parent_id,kind,tax_related,in_budget) VALUES(?,?,?,?,?)",
                              (self.VALUE_CATEGORY, None, "none", 0, 0)).lastrowid
        self._set_category_names(cid, NAMES.get(self.VALUE_CATEGORY) or {})
        return cid

    def update_value(self, aid, date, value):
        """An investment, retirement or asset account is worth `value` on `date` (from its
        statement or website): one value entry that day states it (a snapshot: the value
        itself, never a difference; Package I). Recording the same date again replaces it. The
        account's value is the latest snapshot dated today or earlier, whatever order they were
        typed in. MoneyThistle never looks values up. A value dated before the account's opening
        date is kept as the last value but changes nothing (the opening balance already covers
        that day). A value is a measurement, not a plan: one dated after today is refused (values
        already dated ahead count when their date comes). `change` in the answer is worked out
        for the message only: what the value was before on that date."""
        acc = self.account(aid)
        if acc["type"] not in self.VALUE_TYPES:
            raise ApiError("Values are updated for investment, retirement and asset accounts")
        with about("date"):
            d = parse_date(date, "Date").isoformat()
        if d > today().isoformat():
            raise ApiError("A value can only be recorded for today or earlier", field="date")
        self.refuse_sold(aid, d)
        with about("value"):
            v = to_cents(value, "Value on that date")
        det = dict(acc["details"])
        # Every value recorded, by date (the last one recorded alone can be for any date).
        vals = [x for x in (det.get("values") or []) if isinstance(x, dict) and x.get("date")]
        if not vals and isinstance(det.get("last_value"), dict) and det["last_value"].get("date"):
            vals = [det["last_value"]]
        if v < 0:
            raise ApiError("Enter the value as a figure (no sign)", field="value")
        with self.lock:
            # That date's value entries (the one recorded, and any other on that date) are replaced.
            olds = [r for r in self.q("SELECT id, status FROM transactions WHERE account_id=? AND date=? AND "
                                      "value_cents IS NOT NULL", (aid, d))]
            st = next((r["status"] for r in olds if r["status"] in self.LOCKED), "")
            if st:
                raise self._locked_error(st, f"The value entry already recorded for {d}")
            before = self.balance_on(aid, d)
            for r in olds:
                self.delete_transaction(r["id"])
            change, tid = 0, None
            if not self.before_opening(aid, d):
                change = v - before
                seq = self.q1("SELECT COALESCE(MAX(seq),0) m FROM transactions WHERE account_id=? AND date=?", (aid, d))["m"]
                tid = self.db.execute(
                    "INSERT INTO transactions(account_id,date,number,payee,category_id,memo,amount,status,created,seq,"
                    "value_cents) VALUES(?,?,'','',?,'',0,'',?,?,?)",
                    (aid, d, self._value_category(), utc_stamp(),
                     seq + 10 if seq else 0, v)).lastrowid
                self._commit()
                self._log_row("transaction", tid, None, self._snap("transactions", tid))
            det["last_value"] = {"date": d, "value": v, "tid": tid}
            det["values"] = sorted([x for x in vals if x["date"] != d] + [det["last_value"]], key=lambda x: x["date"])[-120:]
            self.db.execute("UPDATE accounts SET details=? WHERE id=?", (json.dumps(det), aid))
            self._commit()
            self.changed()
        return {"id": tid, "change": change, "value": v}

    def values_due(self, days=30):
        """Investment and retirement accounts whose value hasn't been updated in `days` (from
        their opening date when never): a reminder beside the card statements."""
        out, t = [], today()
        for a in self.accounts(include_closed=False):
            d = a["details"] or {}
            if a["type"] not in self.VALUE_TYPES:
                continue
            if not d.get("value_reminder", a["type"] in self.VALUE_REMIND_TYPES):
                continue
            last = (d.get("last_value") or {}).get("date") or a["opening_date"]
            if (t - dt.date.fromisoformat(last)).days >= days:
                out.append({"kind": "value", "account_id": a["id"], "name": a["name"], "last_date": last,
                            "updated": bool(d.get("last_value")), "balance": a["balance"]})
        return out

    def statement_due(self, aid):
        """What's left to pay on a card's last entered statement: its balance less the
        payments into the card dated after it closed. None when no statement is entered."""
        acc = self.account(aid)
        last = (acc["details"] or {}).get("last_statement") if acc["type"] in self.CARD_TYPES and not acc["details_only"] else None
        if not last or not last.get("date"):
            return None
        # (a payment dated after today hasn't been made yet: it counts once its date comes)
        paid = self.q1("SELECT COALESCE(SUM(amount),0) s FROM transactions WHERE account_id=? AND date>? AND date<=? "
                       "AND amount>0 AND (transfer_id IS NOT NULL OR xlink_id IS NOT NULL)",
                       (aid, last["date"], today().isoformat()))["s"]
        return {"account_id": aid, "name": acc["name"], "date": last["date"], "balance": last["balance"],
                "paid_since": paid, "left": max(0, last["balance"] - paid)}

    def expiries_due(self):
        """Cards with an expiry recorded, however they're kept. A card works through the last day of its
        expiry month: from the 1st of that month a heads-up ("soon"), from the 1st of the next one its
        details are out of date ("past"), until they're updated or the card is closed or deleted."""
        out, t = [], today()
        for a in self.accounts(include_closed=False):
            d = a["details"]
            if a["type"] not in self.CARD_TYPES or not d.get("expiry_month") or not d.get("expiry_year"):
                continue
            first = dt.date(d["expiry_year"], d["expiry_month"], 1)
            if t >= first:
                out.append({"kind": "expiry", "stage": "past" if t >= add_months(first, 1, 1) else "soon",
                            "account_id": a["id"], "name": a["name"], "expiry": first.strftime("%Y-%m")})
        return out

    @staticmethod
    def _with_refs(items):
        """Each reminder's name for putting it off: its kind (an expiry's two stages are two kinds), its
        account and what it's about: the statement's closing date, the date of the last value, or the
        expiry. So the next statement, a new value's month, or the next stage is another reminder."""
        for x in items:
            kind = x.get("kind") or "statement"
            what = x["expiry"] if kind == "expiry" else x["last_date"] if kind == "value" else x["closing_date"]
            x["ref"] = f"{kind}{'-' + x['stage'] if kind == 'expiry' else ''}:{x['account_id']}:{what}"
        return items

    SNOOZE = {"1w": 7, "2w": 14, "1m": None}

    def snooze(self, user_id, ref, length):
        """Put one of today's reminders off for this person: a week, two weeks or a month."""
        if length not in self.SNOOZE:
            raise ApiError("Choose 1 week, 2 weeks or 1 month")
        item = next((x for x in self.statements_due() if x["ref"] == ref), None)
        if not item:
            raise ApiError("That reminder isn't there any more", 404)
        t = today()
        until = (t + dt.timedelta(days=self.SNOOZE[length]) if self.SNOOZE[length] else add_months(t, 1, t.day)).isoformat()
        with self.lock:
            self.db.execute("DELETE FROM snoozes WHERE until<=?", (t.isoformat(),))
            self.db.execute("INSERT OR REPLACE INTO snoozes(user_id,ref,account_id,until) VALUES(?,?,?,?)",
                            (int(user_id), ref, item["account_id"], until))
            self._commit()
        return {"until": until}

    def statements_due(self, users=()):
        """The reminders for Home and Bills & Deposits: cards kept by statement balance whose latest
        statement has closed but whose balance hasn't been entered yet, values to update and cards
        expiring. Without the ones `users` (their ids) have put off for now."""
        off = {r["ref"] for r in self.q(f"SELECT ref FROM snoozes WHERE until>? AND user_id IN ({','.join('?' * len(users))})",
                                        [today().isoformat()] + list(users))} if users else ()
        return [x for x in self._with_refs(self._reminders()) if x["ref"] not in off]

    def _reminders(self):
        out = []
        for a in self.accounts(include_closed=False):
            d = a["details"]
            mode = d.get("card_mode") or ("purchases" if d.get("track_purchases") else "statement")
            if a["type"] not in self.CARD_TYPES or mode != "statement" or not d.get("statement_day"):
                continue
            closing = self.last_closing(d["statement_day"])
            if closing.isoformat() < a["opening_date"]:
                continue
            last = (d.get("last_statement") or {}).get("date") or ""
            if last >= (closing - dt.timedelta(days=3)).isoformat():   # entered (a few days' leeway)
                continue
            out.append({"account_id": a["id"], "name": a["name"], "closing_date": closing.isoformat(),
                        "website": d.get("website") or ""})
        return out + [dict(v, website=(self.account(v["account_id"])["details"] or {}).get("website") or "")
                      for v in self.values_due() + self.expiries_due()]

    def _next_due(self, day, after=None):
        """The next date on this day of the month (the month's last day when shorter),
        from `after` (default today) on."""
        t = after or today()
        d = t.replace(day=min(day, calendar.monthrange(t.year, t.month)[1]))
        return d if d >= t else add_months(t.replace(day=1), 1, day)

    def _sync_card_bill(self, aid, name, det):
        """Keep one scheduled payment for a credit card whose details ask for it: from
        the paying account to the card, monthly on the due day. Turned off, it stops
        (kept inactive, so what was paid stays counted)."""
        bill = self.q1("SELECT * FROM bills WHERE card_account_id=? ORDER BY active DESC, id DESC", (aid,))
        if not det.get("auto_pay") or det.get("pay_from_env_id"):
            # (paid from another environment: the payment is kept there, see System.set_card_payment)
            if bill:
                self.db.execute("UPDATE bills SET active=0 WHERE card_account_id=?", (aid,))
            return
        day = det["due_day"]
        mode = "fixed" if det["pay_mode"] == "fixed" else "average"
        vals = (f"{name} payment", det["pay_from_account_id"], aid, det.get("pay_amount") or 0, mode, day)
        if bill:
            nd = bill["next_date"]
            if not bill["active"] or bill["anchor_day"] != day:
                nd = self._next_due(day).isoformat()
            self.db.execute("UPDATE bills SET payee=?, account_id=?, to_account_id=?, amount=?, amount_mode=?, "
                            "anchor_day=?, next_date=?, frequency='Monthly', kind='transfer', active=1 WHERE id=?",
                            vals + (nd, bill["id"]))
        else:
            self.db.execute("INSERT INTO bills(kind,payee,account_id,to_account_id,amount,amount_mode,anchor_day,"
                            "next_date,frequency,card_account_id,memo) VALUES('transfer',?,?,?,?,?,?,?,'Monthly',?,'')",
                            vals + (self._next_due(day).isoformat(), aid))

    def _to_details_only(self, aid):
        """A tracked card kept as details only from now on: the same account, its entries untouched. The
        payments into it, its own scheduled one and any other, become plain bills that pay it (the same
        items, their history with them); its promotions stay in the tracker under its name. What's
        charged to it only reminds, by reminder_only."""
        stuck = [r["payee"] or r["kind"].title() for r in self.q(
            "SELECT payee, kind FROM bills WHERE active=1 AND account_id=? AND (kind='deposit' OR x_link_id IS NOT NULL) "
            "ORDER BY next_date, id", (aid,))]
        if stuck:
            raise ApiError(self.stuck_message(stuck), field="card_mode")
        self.db.execute("UPDATE bills SET kind='bill', card_auto=(card_account_id IS NOT NULL), to_account_id=NULL, "
                        "card_account_id=:a WHERE active=1 AND kind='transfer' AND (to_account_id=:a OR card_account_id=:a)",
                        {"a": aid})
        self._drop_promo_pointers([aid])

    @staticmethod
    def stuck_message(names):
        names = list(dict.fromkeys(names))
        return ("A card kept as details only can't take deposits or transfers with another environment. "
                f"Move or delete these first: {', '.join(names)}")

    def _to_tracked(self, aid, names, det):
        """A details-only card tracked (again): the bills that pay it become transfers into it, the same
        items. The one its details keep stays theirs (_sync_card_bill goes on from there); with none,
        but a payment asked for, one that's there already under the card's name is taken on."""
        here = det.get("auto_pay") and not det.get("pay_from_env_id")
        own = "kind='bill' AND card_account_id=? AND active=1"
        if here and not self.q1(f"SELECT 1 FROM bills WHERE {own} AND card_auto=1", (aid,)):
            b = next((b for b in self.q(f"SELECT id, payee FROM bills WHERE {own} ORDER BY id", (aid,))
                      if b["payee"] in [f"{n} payment" for n in names]), None)
            if b:
                self.db.execute("UPDATE bills SET card_auto=1 WHERE id=?", (b["id"],))
        self.db.execute("UPDATE bills SET kind='transfer', to_account_id=:a, category_id=NULL, "
                        "card_account_id=CASE WHEN card_auto=1 THEN :a END, card_auto=0 "
                        "WHERE kind='bill' AND card_account_id=:a", {"a": aid})

    def set_details(self, aid, changes, remove=()):
        """Change a few of an account's details in place (what its scheduled card payment says
        when that's changed in Bills & Deposits), leaving the rest and its schedule alone."""
        with self.lock:
            r = self.q1("SELECT details FROM accounts WHERE id=?", (aid,))
            if not r:
                raise ApiError("No such account", 404)
            det = json.loads(r["details"] or "{}")
            det.update(changes)
            for k in remove:
                det.pop(k, None)
            self.db.execute("UPDATE accounts SET details=? WHERE id=?", (json.dumps(det), aid))
            self._commit()
            self.changed()

    def account(self, aid):
        for a in self.accounts():
            if a["id"] == aid:
                return a
        raise ApiError("No such account", 404)

    @staticmethod
    def account_name_key(name):
        """How account names compare (finding 75): ignoring case and stray spaces at either end."""
        return (name or "").strip().casefold()

    def name_free(self, name, aid=None):
        """Finding 75 (Mike's rulings): two accounts in one environment never share a name, so
        transfer pickers and old transfers (which show the other account's name as it is now) can
        always be told apart. A closed account keeps its name (a familiar name used again invites
        entries in the wrong account); a deleted one holds nothing. The app never renames anything
        itself: the refusal suggests the house habit, the name and the account's last 4 digits."""
        key = self.account_name_key(name)
        for r in self.q("SELECT id, name, closed FROM accounts"):
            if r["id"] != aid and self.account_name_key(r["name"]) == key:
                shown = (name or "").strip()
                if r["closed"]:
                    raise ApiError(f'A closed account here is already named "{shown}" (closed accounts keep their names). '
                                   f'Give this one a name of its own, such as its last 4 digits added: "{shown} - 1234".', field="name")
                raise ApiError(f'Another account here is already named "{shown}". Give this one a name of its own, '
                               f'such as its last 4 digits added: "{shown} - 1234".', field="name")

    def save_account(self, data, aid=None):
        name = (data.get("name") or "").strip()
        if not name:
            raise ApiError("An account needs a name", field="name")
        typ = data.get("type") or "Checking"
        if typ not in defaults.ACCOUNT_TYPES:
            raise ApiError("Unknown account type", field="type")
        with about("opening_balance"):
            opening = to_cents(data.get("opening_balance"), "Opening balance")
        with about("opening_date"):
            odate = parse_date(data.get("opening_date") or today().isoformat(), "As of").isoformat()
        with self.atomic():
            # Its name: free in this environment when it's new, renamed, or reopened (an account
            # sharing its name from before this rule keeps it while nothing changes that).
            was_row = self.q1("SELECT name, type, closed, opening_balance, opening_date, details FROM accounts WHERE id=?",
                              (aid,)) if aid else None
            prev = json.loads(was_row["details"] or "{}") if was_row else {}
            if not was_row or self.account_name_key(was_row["name"]) != self.account_name_key(name) \
                    or (was_row["closed"] and not data.get("closed")):
                self.name_free(name, aid)
            sold = self.sold(aid) if aid else None
            if sold and (not data.get("closed") or typ != "Asset" or odate > sold["date"]):
                raise ApiError(f"{sold['name']} was sold on {sold['date']}, so it stays closed. Change that in its sale.", field="closed")
            # Details: replaced when given, kept as they were when not (older screens).
            if "details" in data:
                det = self._clean_details(typ, data.get("details") or {}, prev)
                if prev.get("last_statement") and "last_statement" not in det and typ in self.CARD_TYPES:
                    det["last_statement"] = prev["last_statement"]   # the form doesn't carry it
                if prev.get("last_value") and "last_value" not in det and typ in self.VALUE_TYPES:
                    det["last_value"] = prev["last_value"]
                if prev.get("values") and "values" not in det and typ in self.VALUE_TYPES:
                    det["values"] = prev["values"]
                if prev.get("details_only_periods"):   # (kept by the app, whatever the screen sends)
                    det["details_only_periods"] = prev["details_only_periods"]
            else:
                det = dict(prev)
                if det.get("card_mode") == "details" and typ == "Line of Credit":
                    raise ApiError(self.DETAILS_ONLY_CARD, field="type")
            if was_row:
                self.refuse_physical_change(was_row, prev, typ, det)
            # Kept as details only, or not, from today: net worth over time reads the days it was.
            kept, was_kept = self.is_details_only(typ, det), bool(was_row and self.is_details_only(was_row["type"], prev))
            if kept:
                base = was_row or {"opening_balance": 0, "opening_date": odate}
                if data.get("opening_balance") not in (None, "") and opening != base["opening_balance"]:
                    raise ApiError("A card kept as details only has no balance", field="opening_balance")
                opening, odate = base["opening_balance"], base["opening_date"]
            if kept != was_kept:
                spans = [dict(x) for x in det.get("details_only_periods") or []]
                if kept:
                    spans.append({"from": today().isoformat(), "to": None})
                elif spans:
                    spans[-1]["to"] = today().isoformat()
                det["details_only_periods"] = spans
            if det.get("pay_from_account_id") and det["pay_from_account_id"] == aid and not det.get("pay_from_env_id"):
                raise ApiError("A card can't be paid from itself", field="pay_from_account_id")
            # Its currency: as given, else as it was (or the main currency for a new one).
            was = self.q1("SELECT currency FROM accounts WHERE id=?", (aid,)) if aid else None
            try:
                currency = currencies.clean_code(data.get("currency"),
                                                 was["currency"] if was else self.money_settings()["home"])
            except ValueError as e:
                raise ApiError(str(e), field="currency")
            if aid:
                self.db.execute("UPDATE accounts SET name=?,type=?,opening_balance=?,opening_date=?,"
                                "closed=?,favorite=?,notes=?,details=?,currency=? WHERE id=?",
                                (name, typ, opening, odate, int(bool(data.get("closed"))),
                                 int(bool(data.get("favorite"))), data.get("notes") or "", json.dumps(det),
                                 currency, aid))
            else:
                aid = self.db.execute(
                    "INSERT INTO accounts(name,type,opening_balance,opening_date,favorite,notes,details,currency) "
                    "VALUES(?,?,?,?,?,?,?,?)",
                    (name, typ, opening, odate, int(bool(data.get("favorite"))),
                     data.get("notes") or "", json.dumps(det), currency)).lastrowid
            self._fx = None
            closed = bool(was_row and data.get("closed"))
            if kept and not was_kept and was_row:
                self._to_details_only(aid)
            elif was_kept and not kept:
                self._to_tracked(aid, (was_row["name"], name), det)
            # (a closed card's details never schedule its payment again; a details-only one's never do)
            if kept:
                pass
            elif (typ in self.CARD_TYPES and not closed) or \
                    self.q1("SELECT 1 FROM bills WHERE card_account_id=? AND (active=1 OR ?)", (aid, not closed)):
                self._sync_card_bill(aid, name, det if typ in self.CARD_TYPES else {})
            if closed and not was_row["closed"]:
                self._drop_connected(aid)
            self._commit()
            self.changed()
        return aid

    def delete_account(self, aid, own=False, drop=False):
        """Delete an account with its entries. What's connected to it is kept, no longer pointing at it
        (its bills as plain ones, its promotions under its name), or with `drop` goes as on closing.
        The bills it pays become reminders; deposits into it go with it (see _keep_as_reminders).
        own: a sale taking back an account it made (with the payment it scheduled)."""
        with self.atomic():
            if not own:
                from . import sales
                sales.forget(self, [aid], " (deleted)")
            # Linked halves of transfers in other accounts lose their partner, but keep saying
            # where the money went: "Transfer to <the deleted account> (deleted)".
            name = (self.q1("SELECT name FROM accounts WHERE id=?", (aid,)) or {}).get("name") or "?"
            self.db.execute("UPDATE transactions SET transfer_id=NULL, gone_transfer=? WHERE transfer_id IN "
                            "(SELECT id FROM transactions WHERE account_id=?)", (name + " (deleted)", aid))
            if own:   # (only ever an unused account: the payment scheduled with it was never made)
                self.db.execute("DELETE FROM bills WHERE loan_account_id=?", (aid,))
            elif drop:
                self._drop_connected(aid)
            else:   # (a paid-off loan's payment, not scheduled any more, doesn't come back as a plain bill)
                kept = ",".join(str(i) for i in self._connected_bills(aid))
                self.db.execute(f"UPDATE bills SET active=0 WHERE {self.CONNECTED} AND id NOT IN ({kept})", {"a": aid})
            self._disconnect_bills(aid)
            self._keep_as_reminders(aid)
            self._drop_promo_pointers([aid])   # (the tracker keeps its promotions, under the card's name)
            self.db.execute("DELETE FROM accounts WHERE id=?", (aid,))
            self._drop_asset_links([aid])   # (a link to it goes with it; the other side stays as it is)
            self._commit()
            self.changed()

    # ----- transactions -------------------------------------------------
    TX_SELECT = ("SELECT t.*, a.name AS account_name, c.name AS category_name, a.currency AS currency, "
                 "o.amount AS transfer_amount, oa.currency AS transfer_currency, "
                 "(t.group_id IS NOT NULL AND EXISTS(SELECT 1 FROM paystubs ps WHERE ps.group_id=t.group_id)) AS paystub, "
                 "(SELECT COUNT(*) FROM attachments x WHERE x.transaction_id=t.id) AS attachments, "
                 "p.name AS parent_category_name, c.kind AS category_kind, "
                 "o.account_id AS transfer_account_id, oa.name AS transfer_account_name, "
                 # (part of a sale: the sold asset, or for what's paid without a loan, the one bought)
                 "(SELECT sa.name FROM sales s JOIN accounts sa ON sa.id=CASE WHEN t.part='buy' THEN s.new_asset_id ELSE s.asset_id END "
                 "WHERE s.id=t.sale_id) AS sale_name, (SELECT s.asset_id FROM sales s WHERE s.id=t.sale_id) AS sale_asset_id, "
                 # the scheduled item it was entered from, if any (Make Recurring, Open in Bills & Deposits)
                 "COALESCE((SELECT h.bill_id FROM bill_history h WHERE h.transaction_id=t.id LIMIT 1), "
                 "(SELECT h.bill_id FROM bill_history h WHERE t.transfer_id IS NOT NULL AND h.transaction_id=t.transfer_id "
                 "LIMIT 1), (SELECT ps.bill_id FROM paystubs ps WHERE t.group_id IS NOT NULL AND ps.group_id=t.group_id)) "
                 "AS sched_bill_id "
                 "FROM transactions t JOIN accounts a ON a.id=t.account_id "
                 "LEFT JOIN categories c ON c.id=t.category_id "
                 "LEFT JOIN categories p ON p.id=c.parent_id "
                 "LEFT JOIN transactions o ON o.id=t.transfer_id "
                 "LEFT JOIN accounts oa ON oa.id=o.account_id ")

    def _value_changes(self, aids):
        """For showing value entries (snapshots): how much each changed the account, from the
        balance just before it in the register. Worked out when shown, never stored."""
        out = {}
        for aid in aids:
            a = self.q1("SELECT opening_balance FROM accounts WHERE id=?", (aid,))
            bal = a["opening_balance"] if a else 0
            for r in self.q("SELECT id, amount, value_cents FROM transactions WHERE account_id=? ORDER BY date, seq, id", (aid,)):
                if r["value_cents"] is None:
                    bal += r["amount"]
                else:
                    out[r["id"]] = r["value_cents"] - bal
                    bal = r["value_cents"]
        return out

    def _decorate(self, rows):
        for r in rows:
            if r.get("checkpoint"):   # (a balance checkpoint: the balance it states, never an amount)
                r["value"], r["amount"] = r["value_cents"], 0
        vals = [r for r in rows if r.get("value_cents") is not None and not r.get("checkpoint")]
        if vals:   # a value entry shows the value it states, and (worked out) how much that changed things
            ch = self._value_changes({r["account_id"] for r in vals})
            for r in vals:
                r["value"] = r["value_cents"]
                r["amount"] = ch.get(r["id"], 0)
        for r in rows:
            if r.get("part") == "sold":
                r["category_label"] = "Sold"
            elif r["transfer_account_name"]:
                r["category_label"] = ("Transfer to " if r["amount"] < 0 else "Transfer from ") + r["transfer_account_name"]
            elif r["category_name"]:
                r["category_label"] = (f"{r['parent_category_name']} : {r['category_name']}"
                                       if r["parent_category_name"] else r["category_name"])
            elif r.get("gone_transfer"):
                r["category_label"] = ("Transfer to " if r["amount"] < 0 else "Transfer from ") + r["gone_transfer"]
            elif r.get("sale_name"):
                r["category_label"] = ("Transfer to " if r["amount"] < 0 else "Transfer from ") + r["sale_name"]
            else:
                r["category_label"] = ""
        return rows

    def transactions(self, account_id=None, search=None, start=None, end=None,
                     category_id=None, limit=2000):
        where, args = [], []
        if account_id:
            where.append("t.account_id=?"); args.append(account_id)
        if start:
            where.append("t.date>=?"); args.append(start)
        if end:
            where.append("t.date<=?"); args.append(end)
        if category_id:
            where.append("(t.category_id=? OR c.parent_id=?)"); args += [category_id, category_id]
        kept = self.details_only_cards() if search and not account_id else {}
        if kept:   # (a details-only card is found by its name; its entries aren't shown)
            where.append(f"t.account_id NOT IN ({','.join('?' * len(kept))})"); args += list(kept)
        if search:
            # (a category is found by its name in any language)
            where.append("(t.payee LIKE ? OR t.memo LIKE ? OR t.number LIKE ? OR c.name LIKE ? OR EXISTS("
                         "SELECT 1 FROM category_names n WHERE n.category_id=t.category_id AND n.name LIKE ?))")
            args += [f"%{search}%"] * 5
        sql = self.TX_SELECT + ("WHERE " + " AND ".join(where) if where else "") + \
            " ORDER BY t.date, t.seq, t.id"
        rows = self._decorate(self.q(sql, args))
        if account_id:
            acc = self.q1("SELECT opening_balance FROM accounts WHERE id=?", (account_id,))
            bal = acc["opening_balance"] if acc else 0
            if start or end or category_id or search:
                bal = None
            for r in rows:
                if bal is not None:
                    bal = r["value"] if r.get("value") is not None else bal + r["amount"]
                r["running_balance"] = bal
        rows.reverse()
        return rows[:limit]

    def move_transaction(self, tid, direction):
        """Move an entry earlier or later among the same day's entries in its register,
        so the running balance follows the real order (a deposit before a withdrawal).
        A split payment moves as one."""
        if direction not in ("earlier", "later"):
            raise ApiError("Move earlier or later")
        with self.lock:
            t = self.q1("SELECT account_id, date, group_id FROM transactions WHERE id=?", (tid,))
            if not t:
                raise ApiError("No such transaction", 404)
            day = self.q("SELECT id, group_id FROM transactions WHERE account_id=? AND date=? ORDER BY seq, id",
                         (t["account_id"], t["date"]))
            units, where = [], {}
            for r in day:   # a split payment's lines stay together
                key = ("g", r["group_id"]) if r["group_id"] else ("t", r["id"])
                if key not in where:
                    where[key] = len(units)
                    units.append([])
                units[where[key]].append(r["id"])
            i = where[("g", t["group_id"]) if t["group_id"] else ("t", tid)]
            j = i - 1 if direction == "earlier" else i + 1
            if self.sold(t["account_id"]) and 0 <= j < len(units):   # (its sale comes last, in its own order)
                self.refuse_sale(units[i] + units[j])
            if 0 <= j < len(units):
                units[i], units[j] = units[j], units[i]
                for n, unit in enumerate(units):
                    for rid in unit:
                        self.db.execute("UPDATE transactions SET seq=? WHERE id=?", ((n + 1) * 10, rid))
                self._commit()
                self.changed()
        return {"moved": 0 <= j < len(units)}

    def transaction(self, tid):
        r = self.q(self.TX_SELECT + "WHERE t.id=?", (tid,))
        if not r:
            raise ApiError("No such transaction", 404)
        return self._decorate(r)[0]

    def _remember_payee(self, payee, category_id, amount):
        if payee:
            self.db.execute("INSERT INTO payees(name,category_id,last_amount,used) VALUES(?,?,?,1) "
                            "ON CONFLICT(name) DO UPDATE SET category_id=COALESCE(excluded.category_id, category_id),"
                            "last_amount=excluded.last_amount, used=used+1",
                            (payee, category_id, amount))

    def save_transaction(self, data, tid=None, own=False):
        """Create or change a transaction. data['amount'] is signed (+in, -out),
        or give 'deposit'/'payment'. A 'transfer_account_id' makes it a transfer.
        own: a sale writing its own entry (anyone else can only change that entry's status)."""
        aid = int(data.get("account_id") or 0)
        if not aid or not self.q1("SELECT id FROM accounts WHERE id=?", (aid,)):
            raise ApiError("Choose an account")
        if tid:
            was = self.q1("SELECT value_cents, checkpoint FROM transactions WHERE id=?", (tid,))
            if was and was["checkpoint"]:
                return self._save_checkpoint(tid, data)
            if was and was["value_cents"] is not None:
                return self._save_value_entry(tid, data)
        elif data.get("checkpoint"):
            return self.add_checkpoint(aid, data)
        date = parse_date(data.get("date") or today().isoformat(), "Date").isoformat()
        if data.get("amount_cents") is not None:
            amount = int(data["amount_cents"])
        elif "amount" in data and data.get("amount") not in (None, ""):
            amount = to_cents(data.get("amount"))
        else:
            # Deposit and payment are amounts, never signed (Package I, finding 49): the field says
            # the direction, so "-50" as a payment still takes 50 out.
            # (finding 76: a sign that agrees with the field is fine, -50 as a payment; one that
            # contradicts it is refused)
            amount = typed_amount(data.get("deposit"), "Deposit", "+", DEPOSIT_NEGATIVE) - \
                typed_amount(data.get("payment"), "Withdrawal", "-", WITHDRAWAL_POSITIVE)
        cat0 = data.get("category_id")
        if cat0 and not data.get("transfer_account_id"):
            vc = self.q1("SELECT 1 FROM categories c, accounts a WHERE c.id=? AND a.id=? AND c.parent_id IS NULL "
                         "AND c.name=? COLLATE NOCASE AND a.type IN (?,?,?)",
                         (cat0, aid, self.VALUE_CATEGORY) + tuple(self.VALUE_TYPES))
            if vc:
                raise ApiError("A value is recorded with Update value: it states what the account is worth on a date",
                               field="category_id")
        if amount == 0:
            raise ApiError("Enter an amount")
        status = data.get("status") or ""
        if status not in ("", "C", "R"):
            raise ApiError("status must be '', C or R")
        payee = (data.get("payee") or "").strip()
        memo = (data.get("memo") or "").strip()
        number = str(data.get("number") or "").strip()
        cat = data.get("category_id") or None
        xfer = data.get("transfer_account_id") or None
        if xfer:
            xfer = int(xfer)
            if xfer == aid:
                raise ApiError("A transfer needs two different accounts")
            if not self.q1("SELECT id FROM accounts WHERE id=?", (xfer,)):
                raise ApiError("Unknown transfer account")
            cat = None
        # (an entry from before this rule can still have its status changed, so it can be unlocked and
        # deleted; anything else about it is refused below)
        kept = self.details_only_cards()
        physical = self.physical_assets([aid, xfer]) or aid in kept or xfer in kept
        if physical and not tid:
            self.refuse_physical([aid, xfer])
        if not xfer and not tid and not cat and amount < 0 and not data.get("xlink_id"):
            # A new charge on a card kept for one kind of spending, with no category chosen.
            row = self.q1("SELECT type, details FROM accounts WHERE id=?", (aid,))
            if row["type"] in self.CARD_TYPES:
                try:
                    cat = json.loads(row["details"] or "{}").get("purpose_category_id") or None
                except ValueError:
                    cat = None
        now = utc_stamp()
        with self.lock:
            old = self.q1("SELECT * FROM transactions WHERE id=?", (tid,)) if tid else None
            if tid and not old:
                raise ApiError("No such transaction", 404)
            # (an entry kept from before this rule, left where it is, can still be changed otherwise)
            old_xfer = self.q1("SELECT account_id FROM transactions WHERE id=?", (old["transfer_id"],)) \
                if old and old["transfer_id"] else None
            if not old or old["date"] != date or old["account_id"] != aid or \
                    (xfer or None) != ((old_xfer or {}).get("account_id")):
                self.refuse_before_opening([aid] + ([xfer] if xfer else []), date)
            old_partner = self._snap("transactions", old["transfer_id"]) if old and old["transfer_id"] else None
            # What arrives on the other side (checked before anything is written).
            other = self._received(aid, xfer, amount, data.get("received"), old["transfer_id"] if old else None) \
                if xfer else None
            if physical and (any(old[k] != v for k, v in (
                    ("account_id", aid), ("date", date), ("number", number), ("payee", payee), ("memo", memo), ("amount", amount),
                    ("category_id", int(cat) if cat else None))) or (xfer, other) != (
                    (old_partner["account_id"], old_partner["amount"]) if old_partner else (None, None))):
                self.refuse_physical([aid, xfer])
            if old and old["sale_id"] and not own and (any(old[k] != v for k, v in (
                    ("account_id", aid), ("date", date), ("number", number), ("payee", payee), ("memo", memo), ("amount", amount),
                    ("category_id", int(cat) if cat else None))) or xfer != (old_partner or {}).get("account_id")):
                self.refuse_sale([tid])
            if old:   # (a cleared or reconciled entry can only move between C and R: checked before writing)
                self._check_lock(old, old_partner, {"account_id": aid, "date": date, "number": number, "payee": payee,
                                                    "category_id": int(cat) if cat else None, "memo": memo,
                                                    "amount": amount}, xfer, other, status, data.get("confirm"))
            if old:
                self.db.execute("UPDATE transactions SET account_id=?,date=?,number=?,payee=?,category_id=?,"
                                "memo=?,amount=?,status=? WHERE id=?",
                                (aid, date, number, payee, cat, memo, amount, status, tid))
            else:
                # On a day whose entries were put in order, a new one goes last.
                seq = self.q1("SELECT COALESCE(MAX(seq),0) m FROM transactions WHERE account_id=? AND date=?",
                              (aid, date))["m"]
                tid = self.db.execute("INSERT INTO transactions(account_id,date,number,payee,category_id,memo,"
                                      "amount,status,created,seq) VALUES(?,?,?,?,?,?,?,?,?,?)",
                                      (aid, date, number, payee, cat, memo, amount, status, now,
                                       seq + 10 if seq else 0)).lastrowid
            partner = old["transfer_id"] if old else None
            if xfer:
                if partner:
                    self.db.execute("UPDATE transactions SET account_id=?,date=?,payee=?,memo=?,amount=?,"
                                    "category_id=NULL WHERE id=?",
                                    (xfer, date, payee, memo, other, partner))
                else:
                    partner = self.db.execute(
                        "INSERT INTO transactions(account_id,date,payee,memo,amount,transfer_id,created) "
                        "VALUES(?,?,?,?,?,?,?)", (xfer, date, payee, memo, other, tid, now)).lastrowid
                    self.db.execute("UPDATE transactions SET transfer_id=? WHERE id=?", (partner, tid))
            elif partner:
                self.db.execute("DELETE FROM transactions WHERE id=?", (partner,))
                self.db.execute("UPDATE transactions SET transfer_id=NULL WHERE id=?", (tid,))
            if not xfer:
                self._remember_payee(payee, cat, amount)
            if old:   # (an entered occurrence follows its entry: amount, date, account)
                self._sync_history([tid, partner, old["transfer_id"]])
            self._commit()
            self.changed()
            # The change history: this entry, and the other side of a transfer.
            self._log_row("transaction", tid, old, self._snap("transactions", tid))
            pid = partner if xfer else None
            if old_partner or pid:
                self._log_row("transaction", (old_partner or {}).get("id") or pid, old_partner,
                              self._snap("transactions", pid) if pid else None)
        return tid

    def write_part(self, part, tx, old=None, sale_id=None):
        """One entry of a purchase or a sale, marked with the part of it it is (a transfer's other side
        "<part>:to"). old: the entry there already, changed in place (its status stays)."""
        with self.lock:
            tid = self.save_transaction(dict(tx, status=old["status"] if old else ""), old["id"] if old else None, own=True)
            self.db.execute("UPDATE transactions SET part=?, sale_id=? WHERE id=?", (part, sale_id, tid))
            self.db.execute("UPDATE transactions SET part=?, sale_id=? WHERE transfer_id=?", (part + ":to", sale_id, tid))
            self._commit()
        return tid

    def retire_debt(self, aid):
        """A loan or line of credit whose balance went into a new loan: closed, and nothing more is
        scheduled to pay it."""
        self.set_closed(aid, True)

    # ----- balance checkpoints ---------------------------------------------------------------
    # A balance checkpoint (checking, savings and cash) states the balance the bank shows at its
    # place in the register: from there on the balance starts again from that figure. It has no
    # amount, no category, payee or number, and is never money in or out (no report, budget or
    # scheduled-item average counts it). It's always cleared, yet never locked: its date, balance
    # and memo can change, and it can move within its day. Dated today or earlier, never before
    # the account opened. No difference is ever worked out or kept from it.
    CHECKPOINT_NAME = "Balance checkpoint"

    def _checkpoint_fields(self, acc, data, old=None):
        if acc["type"] not in self.CHECKPOINT_TYPES:
            raise ApiError("Balance checkpoints are for checking, savings and cash accounts")
        with about("date"):
            d = parse_date(data.get("date") or (old["date"] if old else today().isoformat()), "Date").isoformat()
        if d > today().isoformat():
            raise ApiError("A balance checkpoint can only be dated today or earlier", field="date")
        if acc.get("opening_date") and d < acc["opening_date"]:
            raise ApiError(f"A balance checkpoint can't be dated before the account opened ({acc['opening_date']}). "
                           "To change the balance the account started with, edit its opening balance instead.",
                           field="date")
        if data.get("balance_cents") is not None:
            v = int(data["balance_cents"])
        elif data.get("balance") not in (None, ""):
            with about("balance"):
                v = to_cents(data["balance"], "Balance the bank shows")
        elif old:
            v = old["value_cents"]
        else:
            raise ApiError("Enter the balance your bank shows", field="balance")
        memo = data.get("memo")
        memo = (old["memo"] if memo is None and old else (memo or "")).strip()
        return d, v, memo

    def _last_seq(self, aid, date, exclude=None):
        """Where a new entry goes on a day: after every entry already there."""
        r = self.q1("SELECT COALESCE(MAX(seq),0) m, COUNT(*) n FROM transactions WHERE account_id=? AND date=?"
                    + (" AND id<>?" if exclude else ""), (aid, date) + ((exclude,) if exclude else ()))
        return r["m"] + 10 if r["n"] else 0

    def add_checkpoint(self, aid, data):
        """A new balance checkpoint: last among its day's entries (entries added to that day later
        come after it)."""
        acc = self.account(aid)
        d, v, memo = self._checkpoint_fields(acc, data)
        with self.lock:
            tid = self.db.execute(
                "INSERT INTO transactions(account_id,date,number,payee,category_id,memo,amount,status,created,seq,"
                "value_cents,checkpoint) VALUES(?,?,'','',NULL,?,0,'C',?,?,?,1)",
                (aid, d, memo, utc_stamp(), self._last_seq(aid, d), v)).lastrowid
            self._commit()
            self.changed()
            self._log_row("transaction", tid, None, self._snap("transactions", tid))
        return tid

    def _save_checkpoint(self, tid, data):
        """A balance checkpoint changed: its date (to another day: it goes last on that day),
        balance and memo. Never its account, status or anything else."""
        old = self.q1("SELECT * FROM transactions WHERE id=?", (tid,))
        if data.get("account_id") and int(data["account_id"]) != old["account_id"]:
            raise ApiError("A balance checkpoint stays in its own account")
        d, v, memo = self._checkpoint_fields(self.account(old["account_id"]), data, old)
        with self.lock:
            seq = old["seq"] if d == old["date"] else self._last_seq(old["account_id"], d, tid)
            self.db.execute("UPDATE transactions SET date=?, value_cents=?, memo=?, seq=?, amount=0, status='C', "
                            "category_id=NULL, payee='', number='' WHERE id=?", (d, v, memo, seq, tid))
            self._commit()
            self.changed()
            self._log_row("transaction", tid, old, self._snap("transactions", tid))
        return tid

    def checkpoint_without(self, tid):
        """What the account's balance would be without this balance checkpoint (shown before it's
        deleted): the balance walk as if it weren't there."""
        r = self.q1("SELECT id, account_id, checkpoint FROM transactions WHERE id=?", (int(tid),))
        if not r:
            raise ApiError("No such transaction", 404)
        if not r["checkpoint"]:
            raise ApiError("Only for a balance checkpoint")
        return {"balance": self.balance_walk(r["account_id"], None, exclude=r["id"])}

    @staticmethod
    def _not_checkpoint(r, why):
        if r and r.get("checkpoint"):
            raise ApiError(why)

    def _save_value_entry(self, tid, data):
        """A value entry changed in the register: its date, memo, status and the value it states
        (`value`, or the amount typed in its box: a value, never a sign). It stays a snapshot in its
        account; another value already on its new date is replaced by it (one value per date)."""
        old = self.q1("SELECT * FROM transactions WHERE id=?", (tid,))
        d = parse_date(data.get("date") or old["date"], "Date").isoformat()
        if d > today().isoformat() and d != old["date"]:
            raise ApiError("A value can only be recorded for today or earlier", field="date")
        v = old["value_cents"]
        raw = data.get("value") if data.get("value") not in (None, "") else (
            data.get("amount") if data.get("amount_cents") is None else None)
        if raw not in (None, ""):
            with about("amount"):
                v = typed_amount(raw, "Value on that date", "+", "A value can't be negative.")
        if d != old["date"]:
            self.refuse_sold(old["account_id"], d)
        status = data.get("status") if data.get("status") is not None else old["status"]
        if status not in ("", "C", "R"):
            raise ApiError("status must be '', C or R")
        memo = (data.get("memo") if data.get("memo") is not None else old["memo"]).strip()
        payee = (data.get("payee") if data.get("payee") is not None else old["payee"]).strip()
        if (d, v, memo, payee) != (old["date"], old["value_cents"], old["memo"], old["payee"]):
            self.refuse_sale([tid])
        if old["status"] in self.LOCKED and (d, v, memo, payee) != (old["date"], old["value_cents"], old["memo"], old["payee"]):
            raise self._locked_error(old["status"], "This value entry")
        with self.lock:
            for r in self.q("SELECT id, status FROM transactions WHERE account_id=? AND date=? AND value_cents IS NOT NULL "
                            "AND id<>?", (old["account_id"], d, tid)) if d != old["date"] else []:
                if r["status"] in self.LOCKED:
                    raise self._locked_error(r["status"], f"The value entry already recorded for {d}")
                self.delete_transaction(r["id"])
            self.db.execute("UPDATE transactions SET date=?, value_cents=?, memo=?, payee=?, status=?, amount=0 WHERE id=?",
                            (d, v, memo, payee, status, tid))
            self._commit()
            self.changed()
            self._log_row("transaction", tid, old, self._snap("transactions", tid))
        return tid

    def _received(self, aid, xfer, amount, received, partner=None):
        """The other side of a transfer: the same amount, or, between two currencies, what
        arrived (`received`, in the other account's currency; kept as it was when an entry
        is changed without it)."""
        c = {r["id"]: r for r in self.q("SELECT id, name, currency FROM accounts WHERE id IN (?,?)", (aid, xfer))}
        prev = self.q1("SELECT amount FROM transactions WHERE id=?", (partner,)) if partner else None
        return self.other_amount(c[aid], c[xfer], amount, received, prev and prev["amount"])

    @staticmethod
    def other_amount(here, there, amount, received, prev=None):
        """What the other side of a transfer moves (`here` and `there`: each account's name and
        currency; `prev`: what it moves already). The one rule for transfers inside an environment
        and between two."""
        if here["currency"] == there["currency"]:
            return -amount
        sign = 1 if amount < 0 else -1
        if received not in (None, ""):
            with about("received"):
                got = abs(to_cents(received, "Amount received" if amount < 0 else "Amount that left"))
            if not got:
                raise ApiError(f"Enter what arrived in {there['name']}", field="received")
            return sign * got
        if prev:
            return sign * abs(prev)
        side = "arrived in" if amount < 0 else "left"
        raise ApiError(f"{here['name']} is in {here['currency']} and {there['name']} in {there['currency']}: "
                       f"enter how much {side} {there['name']} ({there['currency']})", field="received")

    # ----- change history --------------------------------------------------------------
    audit = None   # set by the System: records a change (kind, id, action, before, after, summary)
    LOG_FIELDS = {"sale": ("date", "price", "data"),
                  "transaction": ("account_id", "date", "number", "payee", "category_id", "memo", "amount", "status",
                                  "value_cents"),
                  "bill": ("kind", "payee", "account_id", "to_account_id", "category_id", "amount", "frequency",
                           "next_date", "anchor_day", "memo", "active", "auto", "auto_enter", "received",
                           "x_link_id", "x_dir", "x_pair", "card_account_id", "x_card"),
                  "account": ("name", "type", "opening_balance", "opening_date", "closed", "favorite", "notes", "details",
                              "currency"),
                  "category": ("name", "parent_id", "kind", "tax_related", "in_budget")}

    def _snap(self, table, rid):
        if not rid:
            return None
        r = self.q1(f"SELECT * FROM {table} WHERE id=?", (rid,))
        return dict(r) if r else None

    def _describe(self, kind, r):
        if not r:
            return ""
        acct = lambda i: (self.q1("SELECT name FROM accounts WHERE id=?", (i,)) or {}).get("name", "") if i else ""
        money = lambda c: f"{'-' if c < 0 else ''}{abs(c) / 100:,.2f}"
        if kind == "transaction":
            if r.get("checkpoint"):
                return f"Balance checkpoint {money(r['value_cents'])} · {r['date']} · {acct(r['account_id'])}"
            if r.get("value_cents") is not None:
                return f"Value {money(r['value_cents'])} · {r['date']} · {acct(r['account_id'])}"
            return f"{r.get('payee') or '(no payee)'} · {money(r['amount'])} · {r['date']} · {acct(r['account_id'])}"
        if kind == "bill":
            return f"{r.get('payee') or r.get('kind', '').title()} · {money(r['amount'])} · {r.get('frequency', '')} · {acct(r['account_id'])}"
        if kind == "account":
            return f"{r.get('name')} ({r.get('type')})"
        if kind == "category":
            return r.get("name", "")
        return ""

    def _log_row(self, kind, oid, before, after, note=""):
        """Record one row's change if it really changed (in what a person sees)."""
        if not self.audit or not oid or (before is None and after is None):
            return
        if self._depth:   # (inside atomic(): recorded once the whole change is committed)
            self._held_log.append((kind, oid, before, after, note))
            return
        fields = self.LOG_FIELDS.get(kind, ())
        if before and after and all(before.get(f) == after.get(f) for f in fields):
            return
        action = "add" if before is None else ("delete" if after is None else "change")
        verb = {"add": "Added", "change": "Changed", "delete": "Deleted"}[action]
        what = {"transaction": "entry", "bill": "scheduled item", "account": "account", "category": "category"}.get(kind, kind)
        try:
            self.audit(kind, oid, action, before, after,
                       note or f"{verb} {what}: {self._describe(kind, after or before)}")
        except Exception:
            import traceback
            traceback.print_exc()   # the history never stops a change from being saved

    def set_group_date(self, gid, date):
        """Move every line of one split payment (and their transfer partners) to a date.
        When it's the latest payment of a monthly loan and moves to another month, the
        loan's next scheduled payment moves by as many months, so the schedule still
        picks up after it (a payment recorded for Dec by mistake and moved to Nov
        leaves Dec's payment due again). Returns the date and any new next date."""
        new = parse_date(date, "Date paid")
        moved_next = None
        self.assert_group_unlocked(gid)
        with self.lock:
            rows = self.q("SELECT id, transfer_id, date FROM transactions WHERE group_id=?", (gid,))
            if not rows:
                raise ApiError("No such payment", 404)
            old = dt.date.fromisoformat(rows[0]["date"])
            ids = [r["id"] for r in rows] + [r["transfer_id"] for r in rows if r["transfer_id"]]
            self.refuse_physical(self._accounts_of(ids))
            # Which loan this pays, if any, and whether it's that loan's latest payment.
            loan = self.q1(f"SELECT l.account_id FROM transactions q JOIN loans l ON l.account_id=q.account_id "
                           f"WHERE q.id IN ({','.join('?' * len(ids))}) LIMIT 1", ids)
            bill = self.q1("SELECT * FROM bills WHERE kind='loan' AND active=1 AND loan_account_id=?",
                           (loan["account_id"],)) if loan else None
            months = (old.year * 12 + old.month) - (new.year * 12 + new.month)
            if bill and months and bill["frequency"] == "Monthly":
                later = self.q1("SELECT 1 FROM transactions p JOIN transactions q ON q.id=p.transfer_id "
                                "WHERE q.account_id=? AND p.date>? AND COALESCE(p.group_id,0)<>?",
                                (loan["account_id"], old.isoformat(), gid)) or \
                    self.q1("SELECT 1 FROM bill_history h JOIN transactions x ON x.id=h.transaction_id WHERE h.bill_id=? "
                            "AND h.date>? AND x.transfer_id IS NULL AND x.group_id IS NULL",   # (one marked paid)
                            (bill["id"], old.isoformat()))
                if not later:
                    nd = add_months(dt.date.fromisoformat(bill["next_date"]), -months, bill["anchor_day"])
                    self.db.execute("UPDATE bills SET next_date=? WHERE id=?", (nd.isoformat(), bill["id"]))
                    moved_next = nd.isoformat()
            self.db.execute(f"UPDATE transactions SET date=? WHERE id IN ({','.join('?' * len(ids))})",
                            [new.isoformat()] + ids)
            self.db.execute("UPDATE paystubs SET date=? WHERE group_id=?", (new.isoformat(), gid))
            self.db.execute(f"UPDATE bill_history SET date=? WHERE transaction_id IN ({','.join('?' * len(ids))})",
                            [new.isoformat()] + ids)   # (the schedule's record moves with it)
            self._commit()
            self.changed()
        return {"date": new.isoformat(), "next_date": moved_next}

    def delete_group(self, gid):
        """Delete every line of one split payment (and their transfer partners)."""
        self.assert_group_unlocked(gid)
        with self.lock:
            for r in self.q("SELECT id FROM transactions WHERE group_id=?", (gid,)):
                self.delete_transaction(r["id"])
            self.db.execute("DELETE FROM paystubs WHERE group_id=?", (gid,))   # a paystub's record goes too
            self._commit()

    # ----- what scheduled items remember of their entries ------------------------------
    # bill_history is what Bills & Deposits, the budget and the averages read as "entered":
    # it follows the register. An entry deleted is no longer an entered occurrence (and that
    # occurrence is due again). One edited, moved to another day or moved to another account keeps
    # its row, with the entry's date, amount and account (Mike, 2026-12-04: an entered occurrence
    # is an ordinary entry linked to its item, not to an account; a move severs nothing).
    def _sync_history(self, tids):
        tids = [t for t in tids if t]
        if not tids:
            return
        marks = ",".join("?" * len(tids))
        gone = []
        for h in self.q(f"SELECT h.* FROM bill_history h WHERE h.transaction_id IN ({marks})", tids):
            x = self.q1("SELECT account_id, date, amount, group_id FROM transactions WHERE id=?", (h["transaction_id"],))
            if not x:
                gone.append(h)
            elif x["group_id"] or self.q1("SELECT 1 FROM bills WHERE id=? AND (kind='loan' OR (received IS NOT NULL AND ?))",
                                          (h["bill_id"], h["by_hand"])):
                # (a paystub keeps its own figure: what reached the account; a loan payment its total; a
                # transfer marked paid what left, when what reached the card is another figure)
                self.db.execute("UPDATE bill_history SET date=? WHERE id=?", (x["date"], h["id"]))
            else:
                self.db.execute("UPDATE bill_history SET date=?, amount=?, account_id=? WHERE id=?",
                                (x["date"], abs(x["amount"]), x["account_id"], h["id"]))
        if gone:
            self._unrecord(gone)

    def _sweep_history(self):
        """Finding 60: before 1.0.16 deleting an entry left its history row behind, and nothing swept
        those rows since (an average counted a deposit twice). At every open, a row whose entry is no
        longer in this file is unrecorded as a deletion today would have it: the row goes, and its item
        steps back only when nothing was entered for it since. Rows with no entry noted aren't
        touched, unless a linked record of the same item and date already records that occurrence.
        One pass, idempotent; opening never fails because of it."""
        try:
            with self.lock:
                rows = [dict(r) for r in self.db.execute(
                    "SELECT h.* FROM bill_history h WHERE h.transaction_id IS NOT NULL "
                    "AND NOT EXISTS (SELECT 1 FROM transactions x WHERE x.id=h.transaction_id)")]
                masked, kept = self._masked_history()
                rows += masked
                if rows:
                    self._unrecord(rows)
                    # (the row kept where two shared an entry now says what that entry says, as any
                    # edit of it would have it: the leftover may have carried the deleted entry's amount)
                    self._sync_history(kept)
                    self._kept_paystub_figures(kept)
                # An unlinked record (an older build wrote one without its entry) is a leftover only when
                # its occurrence is already recorded: a linked record of the same item, same date, whose
                # entry exists (looked at after the clean-up above, so one whose only sibling just went
                # stays). Otherwise it may be the only record of an old occurrence and is never touched.
                twins = [dict(r) for r in self.db.execute(
                    "SELECT h.* FROM bill_history h WHERE h.transaction_id IS NULL AND h.by_hand=0 AND EXISTS ("
                    "SELECT 1 FROM bill_history l JOIN transactions x ON x.id=l.transaction_id "
                    "WHERE l.bill_id=h.bill_id AND l.date=h.date)")]
                if twins:
                    self._unrecord(twins)
                if rows or twins:
                    self._commit()
        except Exception:   # (an odd old file: left as it was, never a refusal to open)
            try:
                self.db.rollback()
            except Exception:
                pass

    def _kept_paystub_figures(self, tids):
        """The kept record of an entry that's a paystub's (its first line) takes the paystub's figure: what
        reached the item's account, after parts split to other accounts, as the paystub's own save writes
        it (finding 60 follow-up). The sync above sets a group's date only, so a leftover's stale amount
        (say, the paycheck first entered as a plain value) would otherwise stay."""
        from . import paystubs
        for tid in tids:
            x = self.q1("SELECT group_id FROM transactions WHERE id=?", (tid,))
            p = x and x["group_id"] and self.q1("SELECT net, lines FROM paystubs WHERE group_id=?", (x["group_id"],))
            if not p:
                continue   # (a plain entry: synced already; a split by category keeps its figure, as an edit would)
            try:
                lines = (json.loads(p["lines"] or "{}") or {}).get("lines") or []
            except ValueError:
                continue
            self.db.execute("UPDATE bill_history SET amount=? WHERE transaction_id=?", (paystubs.deposit_of(p["net"], lines), tid))

    def _masked_history(self):
        """Leftovers whose entry id was handed out again (finding 60 strengthening): the deleted entry
        was the newest, so the next one made took its id, and the row now points at a live entry.
        - Two rows of one item on one entry: the one that describes it stays (its date is the entry's;
          the earliest when both are) and the others are leftovers.
        - A row whose date isn't its entry's date doesn't describe it (history follows the register:
          every path writing or syncing a row gives it its entry's date), so it's a leftover too, but
          only when the entry isn't plainly the item's own (another payee): an entry whose date was
          edited before 1.0.16, when history didn't follow edits yet, kept its row's old date and is
          still that item's, so it stays. The amount is never a signal (a paystub's row carries what
          reached the account, not its first line's amount)."""
        out, kept, groups = [], [], {}
        for r in self.db.execute(
                "SELECT h.*, x.date AS x_date, x.payee AS x_payee, b.payee AS b_payee FROM bill_history h "
                "JOIN transactions x ON x.id=h.transaction_id JOIN bills b ON b.id=h.bill_id ORDER BY h.id"):
            groups.setdefault((r["bill_id"], r["transaction_id"]), []).append(dict(r))
        same = lambda a, b: (a or "").strip().casefold() == (b or "").strip().casefold()
        for group in groups.values():
            keep = next((r for r in group if r["date"] == r["x_date"]), group[0])
            out += [r for r in group if r is not keep]
            if keep["date"] != keep["x_date"] and not same(keep["x_payee"], keep["b_payee"]):
                out.append(keep)
            elif len(group) > 1:
                kept.append(keep["transaction_id"])
        return out, kept

    def _unrecord(self, rows):
        """These history rows' entries are gone: drop the rows, and step each item back to the
        occurrence they stood for when nothing was entered for it since."""
        self.db.execute(f"DELETE FROM bill_history WHERE id IN ({','.join('?' * len(rows))})", [r["id"] for r in rows])
        by_bill = {}
        for r in rows:
            by_bill.setdefault(r["bill_id"], []).append(r)
        for bid, removed in by_bill.items():
            b = self.q1("SELECT * FROM bills WHERE id=?", (bid,))
            if not b or b.get("split_of"):
                continue   # (a deposit's other accounts move with the main one)
            live = self.q("SELECT h.date, h.occurrence FROM bill_history h LEFT JOIN transactions x ON x.id=h.transaction_id "
                          "WHERE h.bill_id=? AND (x.id IS NOT NULL OR h.by_hand=1)", (bid,))
            nd = dt.date.fromisoformat(b["next_date"])
            if next_occurrence(nd, b["frequency"], b["anchor_day"]) is None:
                # Only once: entering it ended it; with its entry gone it's due again.
                if not b["active"] and not live:
                    self.db.execute("UPDATE bills SET active=1 WHERE id=? OR split_of=?", (bid, bid))
                continue
            if not b["active"]:
                continue
            prev = prev_occurrence(nd, b["frequency"], b["anchor_day"])
            if not prev:
                continue
            p = prev.isoformat()
            occs = [r["occurrence"] for r in removed if r.get("occurrence")]
            if occs:
                back = p in occs and not any(r["occurrence"] == p for r in live)
            else:
                # (rows from before occurrences were kept: the entry dated nearest that occurrence,
                # with nothing entered for it or after it)
                latest = dt.date.fromisoformat(max(r["date"] for r in removed))
                back = abs((latest - prev).days) <= (nd - prev).days and \
                    all((r["occurrence"] or r["date"]) < p and r["date"] < latest.isoformat() for r in live)
            if back:
                self.db.execute("UPDATE bills SET next_date=? WHERE id=? OR split_of=?", (p, bid, bid))

    # ----- the entry lock (Mike's rule) ----------------------------------------------------
    # A cleared (C) or reconciled (R) entry is what the bank has confirmed: while it's marked,
    # the only change it takes is between C and R. Amount, date, payee, category, memo, number,
    # account and deleting it are refused until it's marked Uncleared (one entry at a time,
    # confirmed), which unlocks it. A split payment is one unit (one locked line locks it all);
    # a transfer's locked side can't be changed through its other side. Reconciling is exempt.
    LOCKED = ("C", "R")

    @staticmethod
    def _locked_error(status, what="This entry"):
        word = "reconciled" if status == "R" else "cleared"
        return ApiError(f"{what} is {word}, so it can't be changed or deleted. Mark it Uncleared first.", 409,
                        field="status")

    def assert_unlocked(self, ids, what="This entry"):
        """Refuse (before anything is written) when any of these entries, or the other side of a
        transfer among them, is cleared or reconciled."""
        ids = [i for i in ids if i]
        if not ids:
            return
        marks = ",".join("?" * len(ids))
        # (a balance checkpoint is always cleared, yet never locked)
        r = self.q1(f"SELECT t.status FROM transactions t WHERE t.status IN ('C','R') AND t.checkpoint=0 AND (t.id IN ({marks}) "
                    f"OR t.transfer_id IN ({marks})) ORDER BY t.status DESC LIMIT 1", ids + ids)
        if r:
            raise self._locked_error(r["status"], what)

    def assert_group_unlocked(self, gid):
        ids = [r["id"] for r in self.q("SELECT id FROM transactions WHERE group_id=?", (gid,))]
        self.assert_unlocked(ids, "This split payment (one of its lines)")

    def _check_lock(self, old, partner, new, xfer, other, status, confirm):
        changed = any(new[k] != old[k] for k in new) or (xfer or None) != ((partner or {}).get("account_id"))
        if old["status"] in self.LOCKED:
            if changed:
                raise self._locked_error(old["status"])
            if status == "" and not confirm:
                word = "reconciled" if old["status"] == "R" else "cleared"
                raise ApiError(f"This item has already been {word}. Confirm to mark it as Uncleared.", 409, field="status")
        if partner and partner["status"] in self.LOCKED:
            side = {"account_id": xfer, "date": new["date"], "payee": new["payee"], "memo": new["memo"], "amount": other}
            if not xfer or any(side[k] != partner[k] for k in side):
                raise self._locked_error(partner["status"], "The other side of this transfer")
        if old["group_id"] and changed and self.q1("SELECT 1 FROM transactions WHERE group_id=? AND id<>? "
                                                   "AND status IN ('C','R')", (old["group_id"], old["id"])):
            raise ApiError("Another line of this split payment is cleared or reconciled, so the payment can't be "
                           "changed. Mark it Uncleared first.", 409, field="status")

    def delete_transaction(self, tid, keep_history=False, own=False):
        """Delete an entry (and the other side of a transfer). `keep_history`: for an entry about
        to be replaced (a paystub edited), whose schedule history moves to the new one. A cleared or
        reconciled entry (or transfer side) is refused, and one that's part of a sale (own: by it)."""
        if not own:
            self.refuse_sale([tid])
        # A loan payment marked paid: its escrow entry is taken back with its principal.
        escrow = [] if keep_history else [h["escrow_tx_id"] for h in self.q(
            "SELECT escrow_tx_id FROM bill_history WHERE transaction_id=? AND escrow_tx_id IS NOT NULL", (tid,))]
        self.assert_unlocked([tid] + escrow)
        with self.lock:
            r = self._snap("transactions", tid)
            p = self._snap("transactions", r["transfer_id"]) if r and r["transfer_id"] else None
            # The whole entry, for the change history (so undoing the deletion brings back what
            # makes it what it is, not only its row): its scheduled item's record of it, the
            # schedule's place, and a paystub's own record.
            side_r = self._side_of(tid) if r else {}
            side_p = self._side_of(p["id"]) if p else {}
            bill_ids = {h["bill_id"] for h in side_r.get("bill_history", []) + side_p.get("bill_history", [])}
            bills_before = self._bill_states(bill_ids)
            if r and r["transfer_id"]:
                self.db.execute("DELETE FROM transactions WHERE id=?", (r["transfer_id"],))
            self.db.execute("DELETE FROM transactions WHERE id=?", (tid,))
            if not keep_history:
                self._sync_history([tid, (p or {}).get("id")])
            bills_after = self._bill_states(bill_ids)
            moved = [{"id": i, "before": b, "after": bills_after.get(i)} for i, b in bills_before.items() if b != bills_after.get(i)]
            if moved:
                side_r["bills"] = moved
            if r and side_r:
                r["_side"] = side_r
            if p and side_p:
                p["_side"] = side_p
            self._commit()
            self.changed()
        self._log_row("transaction", tid, r, None)
        if p:
            self._log_row("transaction", p["id"], p, None)
        for i in escrow:   # (after its principal: an undo brings it back first, for the record to name)
            self.delete_transaction(i)

    def _side_of(self, tid):
        """What else makes an entry what it is: its scheduled item's record of it (bill_history)
        and, for a paystub's line, the paystub's own record."""
        out = {}
        h = [dict(x) for x in self.q("SELECT * FROM bill_history WHERE transaction_id=?", (tid,))]
        if h:
            out["bill_history"] = h
        r = self.q1("SELECT group_id FROM transactions WHERE id=?", (tid,))
        if r and r["group_id"]:
            ps = self.q1("SELECT * FROM paystubs WHERE group_id=?", (r["group_id"],))
            if ps:
                out["paystub"] = dict(ps)
        return out

    def _bill_states(self, ids):
        """Where these scheduled items (and their other accounts' items) stand: next date, active."""
        ids = [i for i in ids if i]
        if not ids:
            return {}
        marks = ",".join("?" * len(ids))
        return {b["id"]: {"next_date": b["next_date"], "active": b["active"]}
                for b in self.q(f"SELECT id, next_date, active FROM bills WHERE id IN ({marks}) OR split_of IN ({marks})",
                                ids + ids)}

    def restore_side(self, tid, side):
        """Undoing a deletion: put back the entry's side records kept with it (see _side_of), so
        it's as if it had never been deleted: still entered for its scheduled item (which goes back
        to where it was, unless it was changed since), a paystub again."""
        if not side:
            return
        cols = [c[1] for c in self.db.execute("PRAGMA table_info(bill_history)")]
        for h in side.get("bill_history", []):
            if not self.q1("SELECT 1 FROM bills WHERE id=?", (h["bill_id"],)):
                continue   # (its scheduled item was deleted since)
            row = {k: v for k, v in h.items() if k in cols}
            row["transaction_id"] = tid
            if row.get("escrow_tx_id") and not self.q1("SELECT 1 FROM transactions WHERE id=?", (row["escrow_tx_id"],)):
                row["escrow_tx_id"] = None
            cur = self.q1("SELECT bill_id, transaction_id FROM bill_history WHERE id=?", (h["id"],))
            if cur and (cur["bill_id"], cur["transaction_id"]) not in ((h["bill_id"], tid), (h["bill_id"], h["transaction_id"])):
                row.pop("id")   # (its number went to another record since: a new one)
            self.db.execute(f"INSERT OR REPLACE INTO bill_history({','.join(row)}) VALUES({','.join('?' * len(row))})",
                            list(row.values()))
        for b in side.get("bills", []):
            cur = self._bill_states([b["id"]]).get(b["id"])
            if cur and cur == b["after"]:
                self.db.execute("UPDATE bills SET next_date=?, active=? WHERE id=?",
                                (b["before"]["next_date"], b["before"]["active"], b["id"]))
        ps = side.get("paystub")
        if ps:
            pcols = [c[1] for c in self.db.execute("PRAGMA table_info(paystubs)")]
            row = {k: v for k, v in ps.items() if k in pcols}
            self.db.execute(f"INSERT OR REPLACE INTO paystubs({','.join(row)}) VALUES({','.join('?' * len(row))})",
                            list(row.values()))

    def set_status(self, tid, status, confirm=False):
        """One entry's status. C and R move freely between each other; stepping a cleared or
        reconciled entry down to Uncleared (which unlocks it) needs `confirm`, and is only ever done
        one entry at a time (there's no bulk way to it)."""
        if status not in ("", "C", "R"):
            raise ApiError("status must be '', C or R")
        with self.lock:
            before = self._snap("transactions", tid)
            if not before:
                raise ApiError("No such transaction", 404)
            if before.get("checkpoint"):
                raise ApiError("A balance checkpoint is always cleared", 409, field="status")
            if status == "" and before["status"] in self.LOCKED and not confirm:
                word = "reconciled" if before["status"] == "R" else "cleared"
                raise ApiError(f"This item has already been {word}. Confirm to mark it as Uncleared.", 409, field="status")
            self.db.execute("UPDATE transactions SET status=? WHERE id=?", (status, tid))
            self._commit()
            self.changed()
        self._log_row("transaction", tid, before, self._snap("transactions", tid))

    # ----- acting on several register entries at once (Mike's design, Package D) -----------
    # Mass edit: a value given replaces that field in every selected entry. Only Category, Memo,
    # Num and Status: Amount, Date and Payee are never changed in bulk, and nothing is deleted in
    # bulk. Status only to Cleared or Reconciled (stepping down to Uncleared is one entry at a
    # time, confirmed). The entry lock holds: a cleared or reconciled entry takes no field change
    # (a split payment with any locked line is skipped whole; a transfer whose other side is
    # locked, for a change that reaches that side). Transfers, split payments and paychecks take
    # no blanket category change, and a category goes only to entries of its kind (spending
    # categories to money out, income categories to money in).
    BULK_FIELDS = ("category_id", "memo", "number")
    BULK_REASONS = {"locked": "cleared or reconciled (locked)", "transfer": "transfers",
                    "split": "split payments", "paycheck": "paychecks", "kind": "the other kind (money in or out)",
                    "checkpoint": "balance checkpoints", "sale": "parts of an asset's sale", "physical": "money entries of physical assets",
                    "details_only": "entries of cards kept as details only"}

    def _units(self, ids):
        """Register entries as units: one line, or every line of a split payment."""
        units, seen = [], set()
        for i in ids:
            r = self.q1("SELECT * FROM transactions WHERE id=?", (int(i),))
            if not r:
                continue
            key = ("g", r["group_id"]) if r["group_id"] else ("t", r["id"])
            if key in seen:
                continue
            seen.add(key)
            lines = self.q("SELECT * FROM transactions WHERE group_id=? ORDER BY id", (r["group_id"],)) if r["group_id"] else [r]
            units.append(lines)
        return units

    def _accounts_of(self, ids):
        """The accounts these entries are in, and those of their transfers' other sides here."""
        marks = ",".join("?" * len(ids))
        return [r["account_id"] for r in self.q(
            f"SELECT account_id FROM transactions WHERE id IN ({marks}) OR transfer_id IN ({marks})", list(ids) * 2)]

    def bulk_edit(self, ids, changes, apply=False):
        """What a mass edit changes (and, with `apply`, changes it): {changed, skipped: {reason:
        count}, total (the changed entries' net amount, cents), ids}. One action in the change
        history, so it's undone as one."""
        changes = dict(changes or {})
        if "delete" in changes:
            raise ApiError("Entries are deleted one at a time, never in bulk")
        for k in ("amount", "date", "payee", "account_id"):
            if k in changes:
                raise ApiError("Amount, date, payee and account aren't changed in bulk")
        status = changes.get("status")
        if status in ("", "U"):
            raise ApiError("Entries are marked Uncleared one at a time, never in bulk", 409)
        if status not in (None, "C", "R"):
            raise ApiError("status must be C or R")
        fields = {}
        for k in self.BULK_FIELDS:
            if k in changes and changes[k] is not None:
                v = changes[k]
                fields[k] = (int(v) if v else None) if k == "category_id" else str(v).strip()
        cat_kind = None
        if fields.get("category_id"):
            c = self.q1("SELECT kind FROM categories WHERE id=?", (fields["category_id"],))
            if not c:
                raise ApiError("Unknown category")
            cat_kind = c["kind"]
        if not fields and not status:
            raise ApiError("Choose something to change")
        units = self._units(ids or [])
        if not units:
            raise ApiError("Select entries first")
        plan, skipped, total, changed_ids = [], {}, 0, []
        kept = self.details_only_cards()
        for lines in units:
            top, net = lines[0], sum(x["amount"] for x in lines)
            ids_ = [x["id"] for x in lines]
            if top.get("checkpoint"):   # (never changed in bulk, never given a category or status)
                skipped["checkpoint"] = skipped.get("checkpoint", 0) + 1
                continue
            locked = any(x["status"] in self.LOCKED for x in lines)
            transfer = any(x["transfer_id"] or x.get("xlink_id") for x in lines)
            physical = top["value_cents"] is None and self.physical_assets(self._accounts_of(ids_))
            on_file = bool(set(self._accounts_of(ids_)) & set(kept))
            partner_locked = any(x["transfer_id"] and (self.q1("SELECT status FROM transactions WHERE id=?",
                                 (x["transfer_id"],)) or {}).get("status") in self.LOCKED for x in lines)
            split = bool(top["group_id"])
            paycheck = any(x.get("paycheck") is not None for x in lines) or \
                bool(split and self.q1("SELECT 1 FROM paystubs WHERE group_id=?", (top["group_id"],)))
            apply_fields, why = {}, None
            for k, v in fields.items():
                if locked:
                    why = "locked"
                elif top["sale_id"]:
                    why = "sale"
                elif physical:
                    why = "physical"
                elif on_file:
                    why = "details_only"
                elif k == "category_id" and transfer:
                    why = "transfer"
                elif k == "category_id" and split:
                    why = "split"
                elif k == "category_id" and paycheck:
                    why = "paycheck"
                elif k == "category_id" and v and cat_kind in ("income", "expense") and \
                        (cat_kind == "income") != (net > 0):
                    why = "kind"
                elif split:
                    why = "split"          # (a split payment's lines keep their own memos and numbers)
                elif transfer and top.get("xlink_id"):
                    why = "transfer"       # (between environments: changed from its own register)
                elif k == "memo" and partner_locked:
                    why = "locked"         # (a transfer's memo is on both sides)
                else:
                    apply_fields[k] = v
            new_status = status if status and any(x["status"] != status for x in lines) else None
            if why and not apply_fields and not new_status:
                skipped[why] = skipped.get(why, 0) + 1
                continue
            if why:
                skipped[why] = skipped.get(why, 0) + 1   # (partly: what could change, changes)
            if not apply_fields and not new_status:
                continue   # (already so)
            plan.append((lines, apply_fields, new_status))
            total += net
            changed_ids += ids_
        if apply:
            for lines, f, st in plan:
                if f:
                    t = lines[0]
                    partner = self.q1("SELECT account_id FROM transactions WHERE id=?", (t["transfer_id"],)) \
                        if t["transfer_id"] else None
                    data = {"account_id": t["account_id"], "date": t["date"], "number": t["number"], "payee": t["payee"],
                            "category_id": t["category_id"], "memo": t["memo"], "amount_cents": t["amount"],
                            "status": t["status"], "transfer_account_id": partner["account_id"] if partner else None}
                    data.update(f)
                    self.save_transaction(data, t["id"])
                if st:
                    for x in lines:
                        if x["status"] != st:
                            self.set_status(x["id"], st)
        return {"changed": len(plan), "skipped": skipped,
                "reasons": {k: self.BULK_REASONS[k] for k in skipped}, "total": total, "ids": changed_ids,
                "applied": bool(apply)}

    def move_entry(self, tid, account_id):
        """Move an entry put in the wrong account to another one (a split payment or paycheck
        moves whole). Not a transfer (edit it instead), not a cleared or reconciled entry (the
        lock), only between accounts in the same currency. An entry entered from a scheduled
        item keeps its link: it stays entered (moving severs nothing)."""
        r = self.q1("SELECT * FROM transactions WHERE id=?", (int(tid),))
        if not r:
            raise ApiError("No such transaction", 404)
        lines = self.q("SELECT * FROM transactions WHERE group_id=?", (r["group_id"],)) if r["group_id"] else [r]
        if any(x["transfer_id"] or x.get("xlink_id") for x in lines):
            raise ApiError("A transfer isn't moved this way: edit it instead (both sides change together)")
        self._not_checkpoint(r, "A balance checkpoint belongs to its own account")
        if r.get("value_cents") is not None:
            raise ApiError("A value belongs to its own account: record it there with Update value")
        ids = [x["id"] for x in lines]
        self.refuse_sale(ids)
        self.assert_unlocked(ids)
        src = self.q1("SELECT id, name, currency FROM accounts WHERE id=?", (r["account_id"],))
        dest = self.q1("SELECT id, name, currency, closed FROM accounts WHERE id=?", (int(account_id or 0),))
        if not dest:
            raise ApiError("Choose the account to move it to")
        if dest["id"] == src["id"]:
            raise ApiError("It's already in that account")
        if dest["closed"]:
            raise ApiError("That account is closed")
        self.refuse_physical([dest["id"]])
        if dest["currency"] != src["currency"]:
            raise ApiError(f"Only to an account in the same currency ({src['currency']})")
        with self.lock:
            before = [self._snap("transactions", i) for i in ids]
            marks = ",".join("?" * len(ids))
            self.db.execute(f"UPDATE transactions SET account_id=? WHERE id IN ({marks})", [dest["id"]] + ids)
            if r["group_id"]:
                self.db.execute("UPDATE paystubs SET account_id=? WHERE group_id=?", (dest["id"], r["group_id"]))
            self._sync_history(ids)   # (still entered, now in that account)
            self._commit()
            self.changed()
        for b in before:
            self._log_row("transaction", b["id"], b, self._snap("transactions", b["id"]))
        return {"moved": len(ids), "from": src["name"], "to": dest["name"]}

    def duplicate_entry(self, tid):
        """A new entry copied from one (payee, category, memo, amount; a transfer with its other
        account), dated today and Uncleared. The original is untouched (a locked one too). One
        line only: a split payment or paystub is started afresh from its own form."""
        r = self.q1("SELECT * FROM transactions WHERE id=?", (int(tid),))
        if not r:
            raise ApiError("No such transaction", 404)
        self._not_checkpoint(r, "A balance checkpoint isn't duplicated: add a new one for its date")
        if r["group_id"]:
            raise ApiError("A split payment or paystub is copied from its own form")
        if r.get("value_cents") is not None:
            raise ApiError("A value is recorded with Update value, for its own date")
        if r.get("xlink_id"):
            raise ApiError("A transfer with another environment is entered from its own register")
        partner = self.q1("SELECT account_id FROM transactions WHERE id=?", (r["transfer_id"],)) if r["transfer_id"] else None
        return self.save_transaction({"account_id": r["account_id"], "date": today().isoformat(), "number": "",
                                      "payee": r["payee"], "category_id": r["category_id"], "memo": r["memo"],
                                      "amount_cents": r["amount"], "status": "",
                                      "transfer_account_id": partner["account_id"] if partner else None})

    # ----- the split editor (Package H): one editor, two modes ------------------------------
    # From the register, an entry can be split by category after the fact, its split edited or
    # removed, or a plain deposit given a paystub. The total never changes in the editor. The entry
    # lock binds first; loan payment groups and transfers are never split here.
    def _entry_lines(self, tid):
        r = self.q1("SELECT * FROM transactions WHERE id=?", (int(tid),))
        if not r:
            raise ApiError("No such transaction", 404)
        self._not_checkpoint(r, "A balance checkpoint can't be split or given a category")
        return self.q("SELECT * FROM transactions WHERE group_id=? ORDER BY id", (r["group_id"],)) if r["group_id"] else [r]

    def _statement_of(self, line):
        """The card an entry is the statement entry of (None: not a statement entry)."""
        acc = self.q1("SELECT * FROM accounts WHERE id=?", (line["account_id"],))
        if not acc or acc["type"] not in self.CARD_TYPES:
            return None
        if not (str(line.get("payee") or "").endswith(" statement") and str(line.get("memo") or "").startswith("Statement balance")):
            return None
        acc = dict(acc, details=json.loads(acc["details"] or "{}"))
        return acc

    def split_info(self, tid):
        """What the split editor opens with for an entry: its mode (plain, split or paystub), its total
        (cents, positive), its lines, the remainder line's category (None: every line typed, so the
        parts must add up exactly), whether it can be split here and, if not, why."""
        lines = self._entry_lines(tid)
        top = lines[0]
        net = sum(x["amount"] for x in lines)
        gid = top["group_id"]
        paystub = bool(gid and self.q1("SELECT 1 FROM paystubs WHERE group_id=?", (gid,)))
        mode = "paystub" if paystub else ("split" if gid else "plain")
        why = None
        if top["sale_id"]:
            why = "sale"
        elif any(x["status"] in self.LOCKED for x in lines):
            why = "locked"
        elif any(x["transfer_id"] or x.get("xlink_id") for x in lines) and not paystub:
            loan = any(self.q1("SELECT 1 FROM loans l JOIN transactions q ON q.account_id=l.account_id WHERE q.id=?",
                               (x["transfer_id"],)) for x in lines if x["transfer_id"])
            why = "loan" if loan else "transfer"
        card = self._statement_of(top)
        if card is not None and not why:
            if self.card_statement_fields(dict(card, balance=0))["card_mode"] != "statement":
                why = "tracked card"
            elif net >= 0:
                why = "negative statement"
        # The remainder line: a scheduled item's own category, the card's category for a statement, a
        # plain entry's own category; a split typed line by line has none.
        sched = self.scheduled_link(top["id"])
        remainder, has_remainder = None, True
        if card is not None:
            last = card["details"].get("last_statement") or {}
            remainder = last.get("category_id") if last.get("tid") in [x["id"] for x in lines] and "category_id" in last \
                else card["details"].get("purpose_category_id")
        elif sched:
            b = self.q1("SELECT category_id FROM bills WHERE id=?", (sched,))
            remainder = b["category_id"] if b else None
        elif mode == "plain":
            remainder = top["category_id"]
        else:
            has_remainder = False
        parts = [{"id": x["id"], "category_id": x["category_id"], "amount": abs(x["amount"])} for x in lines]
        if has_remainder and mode == "split":
            # (the remainder line itself isn't typed into: the first line in its category holds the rest)
            rest = next((p for p in parts if p["category_id"] == remainder), None)
            carved = [p for p in parts if p is not rest]
        else:
            carved = [] if mode == "plain" else parts
        return {"mode": mode, "total": abs(net), "sign": -1 if net < 0 else 1, "group_id": gid,
                "remainder": has_remainder, "remainder_category_id": remainder if has_remainder else None,
                "lines": carved, "statement": card is not None, "scheduled": bool(sched),
                "paycheck_offered": mode == "plain" and net > 0 and not why and card is None,
                "offered": not why, "why": why}

    def _rewrite_line(self, tid, **fields):
        """Change one line's columns in place, recorded in the change history (so Undo puts it back)."""
        before = self._snap("transactions", tid)
        cols = ",".join(f"{k}=?" for k in fields)
        self.db.execute(f"UPDATE transactions SET {cols} WHERE id=?", list(fields.values()) + [tid])
        self._log_row("transaction", tid, before, self._snap("transactions", tid))

    def resplit(self, tid, lines, remove=False):
        """Save the split editor's category split for an entry (plain or already split): the parts
        carved out of the remainder line (or, with no remainder line, parts that add up exactly), at
        the same total; remove=True makes it a plain entry again (in the remainder line's category, or
        the biggest part's). Its first line keeps its id (its schedule link, its receipts); a scheduled
        item stays as it is; a statement's split is kept for its re-entry review."""
        info = self.split_info(tid)
        if not info["offered"]:
            reasons = {"locked": None, "loan": "A loan payment's parts are its principal and interest: they aren't split here",
                       "transfer": "A transfer isn't split by category", "tracked card": "A statement of a card tracked purchase "
                       "by purchase isn't split (its purchases are)", "negative statement": "A statement where payments "
                       "outweigh the charges isn't split"}
            if info["why"] == "locked":
                self.assert_unlocked([x["id"] for x in self._entry_lines(tid)])
            self.refuse_sale([int(tid)])
            raise ApiError(reasons[info["why"]], 409)
        if info["mode"] == "paystub":
            raise ApiError("This is a paystub: change it in the paystub", 409)
        total, sign = info["total"], info["sign"]
        old = self._entry_lines(tid)
        self.refuse_physical([old[0]["account_id"]])
        if remove:
            cat = info["remainder_category_id"] if info["remainder"] else max(old, key=lambda x: abs(x["amount"]))["category_id"]
            new = [(cat, total)]
        elif info["remainder"]:
            new = self.carve(total, info["remainder_category_id"], lines)
        else:
            new = []
            for ln in lines or []:
                if not isinstance(ln, dict) or ln.get("amount") in (None, ""):
                    continue
                with about("split"):
                    amt = abs(to_cents(ln["amount"], "Amount"))
                if amt:
                    cat = int(ln.get("category_id") or 0) or None
                    if not cat:
                        raise ApiError("Choose a category for each part", field="split")
                    new.append((cat, amt))
            left = total - sum(a for _, a in new)
            if left:
                raise ApiError(f"The parts must add up to the amount: {abs(left) / 100:,.2f} "
                               f"{'still to place' if left > 0 else 'too much'}", field="split")
        if not new:
            raise ApiError("Choose a category for each part", field="split")
        with self.lock:
            top = old[0]
            gid = top["group_id"] if len(new) > 1 else None
            if len(new) > 1 and not gid:
                gid = self.q1("SELECT COALESCE(MAX(group_id),0)+1 AS g FROM transactions")["g"]
            ids = [x["id"] for x in old]
            for i, (cat, amt) in enumerate(new):
                if i < len(ids):
                    self._rewrite_line(ids[i], category_id=cat, amount=sign * amt, group_id=gid)
                else:
                    nid = self.save_transaction({"account_id": top["account_id"], "date": top["date"], "payee": top["payee"],
                                                 "number": top["number"], "memo": top["memo"], "category_id": cat,
                                                 "amount_cents": sign * amt, "status": top["status"]})
                    self._rewrite_line(nid, group_id=gid)
            for extra in ids[len(new):]:
                self.delete_transaction(extra, keep_history=True)
            card = self._statement_of(top)
            if card is not None:
                last = card["details"].get("last_statement") or {}
                if last.get("tid") == top["id"]:
                    rem = info["remainder_category_id"]
                    last["split"] = [{"category_id": c, "amount": f"{a / 100:.2f}"} for c, a in new
                                     if not (c == rem and (c, a) == new[0] and info["remainder"])]
                    det = dict(card["details"], last_statement=last)
                    self.db.execute("UPDATE accounts SET details=? WHERE id=?", (json.dumps(det), card["id"]))
            self._commit()
            self.changed()
        return {"lines": len(new), "group_id": gid}

    def rebalance_split(self, tid, total, lines):
        """Change the amount of a register entry split by category, together with its split (Mike's
        ruling, 2026-12-09: a split never changes a total, and an entry's amount can't change apart
        from its split). The new parts must add up to the new amount exactly (each with a category:
        the editor's top line only counts what's left to place or over). Everything is written in one
        transaction: a failure leaves the entry and its split exactly as they were. Only for a plain
        register split (no scheduled item, no card statement, not a paystub); a cleared or reconciled
        entry stays locked."""
        info = self.split_info(tid)
        if not info["offered"]:
            if info["why"] == "locked":
                self.assert_unlocked([x["id"] for x in self._entry_lines(tid)])
            raise ApiError("This entry's amount isn't changed this way", 409)
        if info["mode"] != "split" or info["remainder"] or info["statement"] or info["scheduled"]:
            raise ApiError("Only a register entry split by category changes its amount this way", 409)
        if total in (None, ""):
            raise ApiError("Enter the amount", field="amount")
        with about("amount"):
            new_total = abs(to_cents(total, "Amount"))
        if not new_total:
            raise ApiError("Enter the amount", field="amount")
        new = []
        for ln in lines or []:
            if not isinstance(ln, dict) or ln.get("amount") in (None, ""):
                continue
            with about("split"):
                amt = abs(to_cents(ln["amount"], "Amount"))
            if amt:
                cat = int(ln.get("category_id") or 0) or None
                if not cat:
                    raise ApiError("Choose a category for each part", field="split")
                new.append((cat, amt))
        left = new_total - sum(a for _, a in new)
        if left or not new:
            raise ApiError(f"The parts must add up to the new amount: {abs(left) / 100:,.2f} "
                           f"{'still to place' if left >= 0 else 'too much'}", field="split")
        sign = info["sign"]
        old = self._entry_lines(tid)
        self.refuse_physical([old[0]["account_id"]])
        before = {x["id"]: self._snap("transactions", x["id"]) for x in old}
        top = old[0]
        ids = [x["id"] for x in old]
        made = []
        with self.atomic():
            gid = top["group_id"] if len(new) > 1 else None
            for i, (cat, amt) in enumerate(new):
                if i < len(ids):
                    self.db.execute("UPDATE transactions SET category_id=?, amount=?, group_id=? WHERE id=?",
                                    (cat, sign * amt, gid, ids[i]))
                else:
                    made.append(self.db.execute(
                        "INSERT INTO transactions(account_id,date,number,payee,category_id,memo,amount,status,created,seq,"
                        "group_id) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
                        (top["account_id"], top["date"], top["number"], top["payee"], cat, top["memo"], sign * amt,
                         top["status"], utc_stamp(), top["seq"], gid)).lastrowid)
            gone = ids[len(new):]
            for extra in gone:
                self.db.execute("DELETE FROM transactions WHERE id=?", (extra,))
            # (checked once more inside the transaction: the entry is exactly its parts)
            kept = ids[:len(new)] + made
            got = self.db.execute(f"SELECT COALESCE(SUM(amount),0) FROM transactions WHERE id IN "
                                  f"({','.join('?' * len(kept))})", kept).fetchone()[0]
            if got != sign * new_total:
                raise ApiError("The parts must add up to the new amount", field="split")
            self.changed()
        for i in ids[:len(new)]:
            self._log_row("transaction", i, before[i], self._snap("transactions", i))
        for i in made:
            self._log_row("transaction", i, None, self._snap("transactions", i))
        for i in gone:
            self._log_row("transaction", i, before[i], None)
        return {"lines": len(new), "group_id": gid, "amount": sign * new_total}

    def remove_paystub(self, tid):
        """Take a paystub off its entry: the entry becomes a plain deposit at what reached the
        account (in the paystub's take-home category), its other lines go. Nothing else changes."""
        info = self.split_info(tid)
        if info["mode"] != "paystub":
            raise ApiError("This entry has no paystub")
        lines = self._entry_lines(tid)
        self.assert_unlocked([x["id"] for x in lines])
        if any(x["transfer_id"] or x.get("xlink_id") for x in lines):
            raise ApiError("This paystub also sends part of the pay to another account: change it in the paystub instead", 409)
        gid = lines[0]["group_id"]
        ps = self.q1("SELECT * FROM paystubs WHERE group_id=?", (gid,))
        with self.lock:
            net = sum(x["amount"] for x in lines)
            keep = lines[0]["id"]
            # (the paystub's record goes with the last of its other lines, so Undo brings it back)
            for x in lines[1:]:
                self.delete_transaction(x["id"], keep_history=True)
            self._rewrite_line(keep, amount=net, category_id=(ps or {}).get("net_category_id"), group_id=None, paycheck=None)
            self.db.execute("DELETE FROM paystubs WHERE group_id=?", (gid,))
            self._commit()
            self.changed()
        return {"id": keep}

    def copy_prefill(self, tid):
        """Duplicate of a split payment or paystub: what its own form starts with, taken from THIS
        payment (not the most recent): a paystub's group (its form reads it), or a split payment's
        lines as they are (each a category or a transfer, with its part's memo), dated today. The
        source is only read, locked or not."""
        r = self.q1("SELECT * FROM transactions WHERE id=?", (int(tid),))
        if not r:
            raise ApiError("No such transaction", 404)
        self._not_checkpoint(r, "A balance checkpoint isn't duplicated: add a new one for its date")
        if not r["group_id"]:
            raise ApiError("Only a split payment or paystub is copied through its form")
        if self.q1("SELECT 1 FROM paystubs WHERE group_id=?", (r["group_id"],)):
            return {"kind": "paystub", "group_id": r["group_id"], "account_id": r["account_id"]}
        lines = self.q("SELECT * FROM transactions WHERE group_id=? ORDER BY id", (r["group_id"],))
        if any(x.get("xlink_id") for x in lines):
            raise ApiError("A payment with a part in another environment can't be copied")
        out = []
        for x in lines:
            partner = self.q1("SELECT account_id FROM transactions WHERE id=?", (x["transfer_id"],)) if x["transfer_id"] else None
            out.append({"amount": x["amount"], "memo": x["memo"], "category_id": None if partner else x["category_id"],
                        "transfer_account_id": partner["account_id"] if partner else None})
        return {"kind": "split", "account_id": r["account_id"], "payee": r["payee"], "number": "",
                "date": today().isoformat(), "lines": out}

    def save_split(self, data):
        """A new split payment: one entry in one account made of several parts (each to a category or
        another account), Uncleared."""
        aid = int(data.get("account_id") or 0)
        if not self.q1("SELECT 1 FROM accounts WHERE id=?", (aid,)):
            raise ApiError("Choose an account")
        lines = [ln for ln in (data.get("lines") or []) if isinstance(ln, dict)]
        if len(lines) < 2:
            raise ApiError("A split payment has at least two parts")
        self.refuse_physical([aid] + [ln.get("transfer_account_id") for ln in lines])   # (before any part is written)
        date = parse_date(data.get("date") or today().isoformat(), "Date").isoformat()
        with self.lock:
            gid = self.q1("SELECT COALESCE(MAX(group_id),0)+1 AS g FROM transactions")["g"]
            ids = []
            for ln in lines:
                ids.append(self.save_transaction({"account_id": aid, "date": date, "payee": data.get("payee") or "",
                                                  "number": data.get("number") or "", "memo": ln.get("memo") or "",
                                                  "amount": ln.get("amount"), "category_id": ln.get("category_id") or None,
                                                  "transfer_account_id": ln.get("transfer_account_id") or None, "status": ""}))
            marks = ",".join("?" * len(ids))
            self.db.execute(f"UPDATE transactions SET group_id=? WHERE id IN ({marks})", [gid] + ids)
            self._commit()
            self.changed()
        return {"group_id": gid, "ids": ids}

    def recurring_prefill(self, tid, frequency="Monthly"):
        """Make Recurring: what the Bills & Deposits card starts with for a scheduled item made
        from an entry. Its kind follows the entry (money out: a bill; money in: a deposit; a
        transfer: a scheduled transfer, from the account money leaves to the one it reaches); a
        split payment's total, under its biggest part's category. The entry is the schedule's
        latest occurrence: the next date is its date plus one period. The account becomes the new
        item's own account when saved; nothing about the entry changes."""
        r = self.q1("SELECT * FROM transactions WHERE id=?", (int(tid),))
        if not r:
            raise ApiError("No such transaction", 404)
        self._not_checkpoint(r, "A balance checkpoint isn't scheduled")
        lines = self.q("SELECT * FROM transactions WHERE group_id=?", (r["group_id"],)) if r["group_id"] else [r]
        net = sum(x["amount"] for x in lines)
        biggest = max(lines, key=lambda x: abs(x["amount"]))
        partner = self.q1("SELECT account_id FROM transactions WHERE id=?", (r["transfer_id"],)) \
            if r["transfer_id"] and not r["group_id"] else None
        d = dt.date.fromisoformat(r["date"])
        nxt = next_occurrence(d, frequency or "Monthly", d.day)
        out = {"payee": r["payee"], "amount": abs(net), "memo": r["memo"] if not r["group_id"] else "",
               "frequency": frequency or "Monthly", "next_date": nxt.isoformat() if nxt else r["date"],
               "last_date": r["date"], "category_id": None if partner else biggest["category_id"]}
        if partner:
            src, dst = (r["account_id"], partner["account_id"]) if r["amount"] < 0 else (partner["account_id"], r["account_id"])
            out.update(kind="transfer", account_id=src, to_account_id=dst)
        else:
            out.update(kind="bill" if net < 0 else "deposit", account_id=r["account_id"], to_account_id=None)
        return out

    def scheduled_link(self, tid):
        """The scheduled item an entry was entered from (None: typed in by hand)."""
        r = self.q1("SELECT id, group_id, transfer_id FROM transactions WHERE id=?", (int(tid),))
        if not r:
            return None
        ids = [r["id"]] + ([r["transfer_id"]] if r["transfer_id"] else [])
        if r["group_id"]:
            ids += [x["id"] for x in self.q("SELECT id FROM transactions WHERE group_id=?", (r["group_id"],))]
            ps = self.q1("SELECT bill_id FROM paystubs WHERE group_id=?", (r["group_id"],))
            if ps and ps["bill_id"]:
                return ps["bill_id"]
        h = self.q1(f"SELECT bill_id FROM bill_history WHERE transaction_id IN ({','.join('?' * len(ids))}) LIMIT 1", ids)
        return h["bill_id"] if h else None

    def payees(self):
        return self.q("SELECT p.*, c.name AS category_name FROM payees p "
                      "LEFT JOIN categories c ON c.id=p.category_id ORDER BY used DESC, name LIMIT 500")

    def reconcile_scope(self, aid, statement_date=None):
        """What balancing an account against a statement starts from, and what's in it: only
        what's dated on or before the statement's date belongs to it (an entry already reconciled
        for a later statement plays no part). With a balance checkpoint on or before that date,
        the latest one is where it starts (its balance plus what's reconciled after it); entries at
        or before it are out of scope, and a checkpoint is never one to tick. Without one: the
        opening balance plus what's reconciled. {start, checkpoint: {id, date} or None, items}."""
        acc = self.account(aid)
        sdate = parse_date(statement_date or today().isoformat(), "Statement date").isoformat()
        cp = self.q1("SELECT id, date, seq FROM transactions WHERE account_id=? AND checkpoint=1 AND date<=? "
                     "ORDER BY date DESC, seq DESC, id DESC LIMIT 1", (aid, sdate))
        start = self.balance_walk(aid, sdate, reconciled=True, opening=acc) if cp else acc["opening_balance"] + self.q1(
            "SELECT COALESCE(SUM(amount),0) s FROM transactions WHERE account_id=? AND status='R' AND date<=?",
            (aid, sdate))["s"]
        after = " AND (t.date>? OR (t.date=? AND (t.seq>? OR (t.seq=? AND t.id>?))))" if cp else ""
        items = self._decorate(self.q(self.TX_SELECT + "WHERE t.account_id=? AND t.status!='R' AND t.value_cents IS NULL "
                                      "AND t.date<=?" + after + " ORDER BY t.date, t.seq, t.id",
                                      (aid, sdate) + ((cp["date"], cp["date"], cp["seq"], cp["seq"], cp["id"]) if cp else ())))
        return {"start": start, "statement_date": sdate, "items": items,
                "checkpoint": {"id": cp["id"], "date": cp["date"]} if cp else None}

    def reconcile(self, aid, statement_balance, statement_date, ids):
        """Balance an account against a statement: the chosen transactions become
        reconciled when the totals agree."""
        target = to_cents(statement_balance, "Statement ending balance")
        ids = [int(i) for i in ids or []]
        sdate = parse_date(statement_date or today().isoformat(), "Statement date").isoformat()
        with self.lock:
            scope = self.reconcile_scope(aid, sdate)
            base = scope["start"]
            ok = {t["id"]: t["amount"] for t in scope["items"]}
            ids = [i for i in ids if i in ok]   # (out of scope: before its checkpoint, after its date, a checkpoint)
            chosen = sum(ok[i] for i in ids)
            marks = ",".join("?" * len(ids))
            diff = target - (base + chosen)
            if diff != 0:
                raise ApiError(f"The statement is off by {diff / 100:.2f}. Check the marked transactions.")
            if ids:
                self.db.execute(f"UPDATE transactions SET status='R' WHERE account_id=? AND id IN ({marks})",
                                [aid] + ids)
            self.db.execute("UPDATE accounts SET reconciled_balance=?, reconciled_date=? WHERE id=?",
                            (target, sdate, aid))
            self._commit()
            self.changed()
        return {"reconciled": len(ids)}

    # ----- bills & deposits --------------------------------------------
    def schedule_from_entry(self, tid, today=None):
        """A new scheduled item started from a register entry (Schedule…, for after moving in
        from another program): who, how much, the category and the account from the entry; how
        often and the next date from the same payee's other entries in that account, shaped
        like this one (single or split); an amount that differs from time to time varies, at
        its average. Nothing is saved: the person checks it first. Also says whether that payee
        is already scheduled on this account."""
        t = self.q1("SELECT * FROM transactions WHERE id=?", (tid,))
        if not t:
            raise ApiError("No such transaction", 404)
        self._not_checkpoint(t, "A balance checkpoint isn't scheduled")
        today = today or dt.date.today()
        acc, payee = t["account_id"], (t["payee"] or "").strip()
        amount, cat, memo, other = t["amount"], t["category_id"], t["memo"] or "", None
        if t["group_id"]:
            # A split payment counts once, at its total, in the category of its biggest part.
            parts = self.q("SELECT * FROM transactions WHERE group_id=? AND account_id=?", (t["group_id"], acc))
            amount = sum(p["amount"] for p in parts)
            same = [p for p in parts if (p["amount"] > 0) == (amount > 0)] or parts
            cat, memo = max(same, key=lambda p: abs(p["amount"]))["category_id"], ""
        elif t["transfer_id"]:
            o = self.q1("SELECT account_id FROM transactions WHERE id=?", (t["transfer_id"],))
            other = o["account_id"] if o else None
        # The same payee's entries in this account, in the same direction (a split payment once).
        rows, groups = [], {}
        for r in (self.q("SELECT id, date, amount, group_id FROM transactions WHERE account_id=? AND "
                         "lower(trim(payee))=lower(?) ORDER BY date, id", (acc, payee)) if payee else []):
            if not r["group_id"]:
                rows.append(dict(r))
            elif r["group_id"] in groups:
                groups[r["group_id"]]["amount"] += r["amount"]
            else:
                groups[r["group_id"]] = dict(r)
                rows.append(groups[r["group_id"]])
        like = [r for r in rows if (r["amount"] > 0) == (amount > 0) and r["amount"]]
        shaped = [r for r in like if bool(r["group_id"]) == bool(t["group_id"])]
        if len(shaped) >= 2:
            like = shaped   # (take-home-only deposits and paystubs can follow different patterns)
        dates = sorted({r["date"] for r in like}) or [t["date"]]
        freq, last_day = guess_frequency(dates)
        nxt = dt.date.fromisoformat(dates[-1])
        anchor = 31 if last_day else nxt.day
        for _ in range(1000):
            if nxt > today:
                break
            nxt = next_occurrence(nxt, freq, anchor)
        amounts = [abs(r["amount"]) for r in like[-6:]]
        varies = len(set(amounts)) > 1
        avg = int(round(sum(amounts) / len(amounts))) if varies else abs(amount)
        start = {"payee": payee, "memo": memo, "frequency": freq, "last_day": last_day, "next_date": nxt.isoformat(),
                 "amount": avg, "estimate": avg if varies else abs(amount), "amount_mode": "average" if varies else "fixed",
                 "average_count": 12, "category_id": cat, "account_id": acc}
        if other:
            # A transfer: from the account the money left, to the one it reached.
            start.update(kind="transfer", category_id=None, account_id=acc if amount < 0 else other,
                         to_account_id=other if amount < 0 else acc)
        else:
            start["kind"] = "deposit" if amount > 0 else "bill"
            # A paycheck: marked as one, a paystub, or pay in Wages & Salary (not the employer's match).
            full = next((c["full_name"] for c in self.categories() if c["id"] == cat), "") if cat else ""
            wages = bool(re.fullmatch(r"Wages & Salary( : (?!Employer Matching).*)?", full or ""))
            stub = bool(t["group_id"]) and bool(self.q1("SELECT 1 FROM paystubs WHERE group_id=?", (t["group_id"],)))
            if amount > 0 and (t["paycheck"] is not None or stub or wages):
                start["paycheck"] = True
        already = next(({"frequency": b["frequency"], "last_day": b.get("last_day"), "next_date": b["next_date"]}
                        for b in self.bills() if not b.get("split_of") and payee
                        and (b["payee"] or "").strip().lower() == payee.lower()
                        and acc in (b["account_id"], b.get("to_account_id"))), None)
        return {"start": start, "already": already}

    @staticmethod
    def card_statement_fields(card):
        """What a payment into a card carries about it (an account row with its balance): how the
        card is kept, its closing day, what it owes now and its last statement."""
        cd = card["details"] or {}
        return {"card_mode": cd.get("card_mode") or ("purchases" if cd.get("track_purchases") else "statement"),
                "statement_day": cd.get("statement_day"),
                # (owed today: a payment dated ahead isn't made yet)
                "card_owed": max(0, -card.get("balance_today", card["balance"])),
                "last_statement": cd.get("last_statement")}

    NO_ACCOUNT = "No account"

    def reminder_only(self, b, cards=None):
        """Whether a scheduled item only reminds (Mike's rulings, 2026-12-28): it has no paying account, or
        its paying account is a card kept as details only (no register to post to), and that alone
        decides it. It comes due and records what was paid, and posts nothing. Every screen reads it
        from here (bills() says it as "reminder"). cards: details_only_cards(), when at hand."""
        return not b["account_id"] or b["account_id"] in (self.details_only_cards() if cards is None else cards)

    def pays_card_here(self, b, cards=None):
        """Whether marking this item paid pays a card here (Mike's ruling, 2026-12-29): a transfer whose paying
        account was deleted, into a card or line of credit with a register, open or closed. The card's side
        is entered; there's no other side. cards: details_only_cards(), when at hand."""
        if b["kind"] != "transfer" or b["account_id"] or b.get("x_link_id") or not b["to_account_id"]:
            return False
        a = self.q1("SELECT type FROM accounts WHERE id=?", (b["to_account_id"],))
        return bool(a) and a["type"] in self.CARD_TYPES and \
            b["to_account_id"] not in (self.details_only_cards() if cards is None else cards)

    def bills(self):
        rows = self.q("SELECT b.*, a.name AS account_name, COALESCE(ta.name, la.name) AS to_account_name, "
                      "c.name AS category_name, p.name AS parent_category_name FROM bills b "
                      "LEFT JOIN accounts a ON a.id=b.account_id LEFT JOIN accounts ta ON ta.id=b.to_account_id "
                      "LEFT JOIN accounts la ON la.id=b.loan_account_id "
                      "LEFT JOIN categories c ON c.id=b.category_id LEFT JOIN categories p ON p.id=c.parent_id "
                      "WHERE b.active=1 ORDER BY b.next_date, b.payee")
        # A loan that's paid off has no more payments to make: its payment isn't scheduled (and
        # comes back if its last payment is deleted).
        loans_here = {r["loan_account_id"] for r in rows if r["kind"] == "loan" and r.get("loan_account_id")}
        if loans_here:
            paid_off = {a["id"] for a in self.q(
                f"SELECT a.id, a.opening_balance + COALESCE((SELECT SUM(amount) FROM transactions t "
                f"WHERE t.account_id=a.id),0) AS bal FROM accounts a WHERE a.id IN ({','.join('?' * len(loans_here))})",
                list(loans_here)) if a["bal"] >= 0}
            rows = [r for r in rows if not (r["kind"] == "loan" and r.get("loan_account_id") in paid_off)]
        t = today().isoformat()
        # Card payments kept by the card's details: "pay the full balance" expects what
        # the card owes now; each links to where the card can be paid online.
        kept = self.details_only_cards()
        cards = {a["id"]: a for a in self.accounts() if a["details"].get("auto_pay") and a["id"] not in kept} \
            if any(r.get("card_account_id") for r in rows) else {}
        # Each account's website (its details): money coming in or moving between accounts
        # links to the bank's site ("View account"); a bill links to where it's paid.
        # A payment into a card is a card payment however it was scheduled (by the card's
        # details or as a plain transfer): it's a bill too, and links to the card's website.
        sites, card_ids, all_cards = {}, set(), None
        for a in self.q("SELECT id, type, details FROM accounts"):
            if a["type"] in self.CARD_TYPES:
                card_ids.add(a["id"])
            w = site_of(a["details"])
            if w:
                sites[a["id"]] = w
        for r in rows:
            r["reminder"] = self.reminder_only(r, kept)
            r["pays_card"] = r["reminder"] and self.pays_card_here(r, kept)
            if not r["account_id"]:
                r["account_name"] = self.NO_ACCOUNT
            if r["kind"] == "bill" and r.get("card_account_id") in kept:
                r["to_account_name"] = kept[r["card_account_id"]]   # (the details-only card it pays)
            r["pay_url"] = r.get("pay_url") or (sites.get(r["loan_account_id"], "") if r["kind"] == "loan" else "")
            to_card = r.get("card_account_id") or (r["kind"] == "transfer" and r.get("to_account_id") in card_ids
                                                   and r.get("to_account_id"))
            if to_card:
                r["to_card"] = True
                r["pay_url"] = r["pay_url"] or sites.get(to_card, "")
            r["account_url"] = sites.get(r["account_id"], "")
            r["overdue"] = r["next_date"] < t
            r["days_until"] = (dt.date.fromisoformat(r["next_date"]) - today()).days
            r["last_day"] = r["anchor_day"] >= 31 and r["frequency"] in MONTH_BASED
            card = cards.get(r.get("card_account_id"))
            if card:
                cd = card["details"]
                r["pay_url"] = r["pay_url"] or cd.get("website") or ""
                r["pay_full"] = cd.get("pay_mode") == "full"
                r.update(self.card_statement_fields(card))
            elif to_card and r["kind"] == "transfer" and not r.get("card_account_id"):
                # A plain transfer into a card here: what it pays is decided by the card the money
                # goes into, so a statement can go in with it too.
                if all_cards is None:
                    all_cards = {a["id"]: a for a in self.accounts() if a["type"] in self.CARD_TYPES}
                if to_card in all_cards:
                    r.update(self.card_statement_fields(all_cards[to_card]))
            r["category_label"] = (f"{r['parent_category_name']} : {r['category_name']}"
                                   if r["parent_category_name"] else (r["category_name"] or ""))
            if r.get("x_link_id"):
                r["to_account_name"] = r.get("x_label") or "another environment"
            r["estimate"] = r["amount"]
            r["history"] = self.q("SELECT date, amount FROM bill_history WHERE bill_id=? "
                                  "ORDER BY date DESC, id DESC LIMIT ?", (r["id"], max(1, r["average_count"])))
            r["amount"] = self.expected_amount(r, r["history"])
            if card and r.get("pay_full"):
                # What the card owes now: as of today, so a payment dated ahead (already in the
                # register) counts once its date comes, not before.
                r["amount"] = max(0, -card["balance_today"])
        # A deposit into more than one account: the main one lists the others ("splits") and
        # their total with it. The others stay in the list (forecasts and budgets count them);
        # lists people read leave them out (split_of).
        by_main = {}
        for r in rows:
            if r.get("split_of"):
                by_main.setdefault(r["split_of"], []).append(r)
        for r in rows:
            subs = by_main.get(r["id"], [])
            r["splits"] = [{"id": c["id"], "account_id": c["account_id"], "account_name": c["account_name"],
                            "amount": c["amount"], "estimate": c["estimate"], "amount_mode": c["amount_mode"],
                            "average_count": c["average_count"], "history": c["history"]} for c in subs]
            r["split_total"] = r["amount"] + sum(c["amount"] for c in subs)
        return rows

    def expected_amount(self, b, history=None):
        """What to expect next time. Fixed: the set amount. Varies: the average of up
        to the last `average_count` recorded amounts, or the estimate before any."""
        if b.get("amount_mode") != "average" or b.get("kind") == "loan":
            return b["amount"]
        if history is None:
            history = self.q("SELECT amount FROM bill_history WHERE bill_id=? ORDER BY date DESC, id DESC LIMIT ?",
                             (b["id"], max(1, b["average_count"])))
        if not history:
            return b["amount"]
        return int(round(sum(h["amount"] for h in history) / len(history)))

    def save_bill(self, data, bid=None):
        kind = data.get("kind") or "bill"
        if kind not in ("bill", "deposit", "transfer"):
            raise ApiError("kind must be bill, deposit or transfer")
        aid = int(data.get("account_id") or 0) or None
        # (a bill can be only a reminder, with no paying account; a transfer only while it's one already,
        # its account deleted)
        if not aid and kind != "bill" and not (kind == "transfer" and bid and self.q1(
                "SELECT 1 FROM bills WHERE id=? AND kind='transfer' AND account_id IS NULL", (bid,))):
            raise ApiError("Choose an account", field="account_id")
        to_aid = int(data.get("to_account_id") or 0) or None
        x_link = int(data.get("x_link_id") or 0) or None
        if x_link and kind == "transfer":
            to_aid = None
            if data.get("x_dir") not in ("in", "out"):
                raise ApiError("x_dir must be in or out")
        elif kind == "transfer" and (not to_aid or to_aid == aid):
            raise ApiError("A transfer needs a different 'to' account")
        # A card kept as details only can be what a bill is charged to: the bill only reminds. Nothing else
        # comes from one, except an item that did before (it reminds too, and can still be changed).
        old = self.q1("SELECT * FROM bills WHERE id=?", (bid,)) if bid else None
        charged = aid in self.details_only_cards() and (
            kind == "bill" or bool(old and kind == "transfer" and old["kind"] == kind and old["account_id"] == aid))
        self.refuse_physical([None if charged else aid, to_aid if kind == "transfer" else None])
        card = self._bill_card(data, old, kind, aid)
        amount = typed_amount(data.get("amount"), "Amount", *KIND_SIGN.get(kind, (None, None)))
        mode = data.get("amount_mode") or "fixed"
        if mode not in ("fixed", "average"):
            raise ApiError("amount_mode must be fixed or average")
        try:
            avg_n = int(data.get("average_count") or 12)
        except ValueError:
            raise ApiError("The number of payments to average must be a whole number")
        if not 1 <= avg_n <= 99:
            raise ApiError("Please enter a number between 1 and 99.")
        if not amount and mode == "fixed":
            raise ApiError("Enter an amount (or choose 'The amount varies')")
        freq = data.get("frequency") or "Monthly"
        if freq not in defaults.FREQUENCIES:
            raise ApiError("Unknown frequency")
        nd = parse_date(data.get("next_date") or today().isoformat(), "Next date")
        anchor = nd.day
        # "On the last day of the month": the date moves to its month's last day and
        # every later date lands on the last day of its month (28th-31st).
        if data.get("last_day") and freq in MONTH_BASED:
            nd = nd.replace(day=calendar.monthrange(nd.year, nd.month)[1])
            anchor = 31
        received = None
        if kind == "transfer" and (to_aid or x_link) and data.get("received") not in (None, ""):
            with about("received"):
                received = abs(to_cents(data.get("received"), "Usually arrives")) or None
        pay_url = web_address(data.get("pay_url"), "pay_url") if "pay_url" in data else None
        vals = (kind, (data.get("payee") or "").strip(), aid, to_aid if kind == "transfer" else None,
                (data.get("category_id") or None) if kind != "transfer" else None,
                amount, freq, nd.isoformat(), anchor, (data.get("memo") or "").strip())
        # (its other accounts, checked before anything is written: audit card 13)
        wanted = self._wanted_splits(bid, kind, aid, data)
        with self.atomic():
            if bid:
                self.db.execute("UPDATE bills SET kind=?,payee=?,account_id=?,to_account_id=?,category_id=?,"
                                "amount=?,frequency=?,next_date=?,anchor_day=?,memo=?,amount_mode=?,average_count=? "
                                "WHERE id=?", vals + (mode, avg_n, bid))
            else:
                bid = self.db.execute("INSERT INTO bills(kind,payee,account_id,to_account_id,category_id,amount,"
                                      "frequency,next_date,anchor_day,memo,amount_mode,average_count) "
                                      "VALUES(?,?,?,?,?,?,?,?,?,?,?,?)", vals + (mode, avg_n)).lastrowid
            if x_link and kind == "transfer":
                self.db.execute("UPDATE bills SET x_link_id=?, x_dir=?, x_label=? WHERE id=?",
                                (x_link, data["x_dir"], (data.get("x_label") or "")[:200], bid))
                if "x_pair" in data:
                    self.db.execute("UPDATE bills SET x_pair=? WHERE id=?", (data["x_pair"], bid))
            else:   # (one paying a details-only card in another environment remembers its other half)
                self.db.execute("UPDATE bills SET x_link_id=NULL, x_dir=NULL, x_label=NULL, "
                                "x_pair=CASE WHEN kind='bill' AND x_card IS NOT NULL THEN x_pair END WHERE id=?", (bid,))
            if card is not None:
                self.db.execute("UPDATE bills SET card_account_id=?, x_card=?, card_auto=0, x_pair=NULL WHERE id=?", card + (bid,))
            if "auto" in data:
                auto = bool(data.get("auto"))
                self.db.execute("UPDATE bills SET auto=?, auto_enter=? WHERE id=?",
                                (int(auto), int(auto and bool(data.get("auto_enter"))), bid))
            if self.reminder_only({"account_id": aid}):   # (a reminder has no register to be recorded in)
                self.db.execute("UPDATE bills SET auto_enter=0 WHERE id=?", (bid,))
            if "paycheck" in data:
                # A paycheck: its amount is the take-home pay; entering it can bring a paystub.
                self.db.execute("UPDATE bills SET paycheck=? WHERE id=?",
                                (int(bool(data.get("paycheck")) and kind == "deposit"), bid))
            if "pay_url" in data:
                self.db.execute("UPDATE bills SET pay_url=? WHERE id=?", (pay_url or None, bid))
            if "received" in data or kind != "transfer":
                # A transfer between two currencies: what usually arrives (optional).
                self.db.execute("UPDATE bills SET received=? WHERE id=?", (received, bid))
            self._save_splits(bid, kind, wanted)
            self.changed()
        return bid

    def _bill_card(self, data, old, kind, aid):
        """Which details-only card a bill pays, as the columns to write (card_account_id, x_card: one in
        another environment, checked by System.save_scheduled), or None to leave them. A card with a
        register is paid by a transfer into it, never this way."""
        old = old or {}
        was = (old.get("card_account_id"), old.get("x_card")) if old.get("kind") == "bill" else (None, None)
        if kind != "bill":
            return (None, None) if any(was) else None
        if "card_account_id" not in data and "x_card" not in data:
            want = was
        else:
            want = (int(data.get("card_account_id") or 0) or None, data.get("x_card") or None)
        if want[0] and want != was:
            a = self.q1("SELECT closed FROM accounts WHERE id=?", (want[0],))
            if not a or a["closed"] or want[0] not in self.details_only_cards():
                raise ApiError("Choose a card kept as details only. A card with a register is paid with a transfer into it",
                               field="card_account_id")
        if want[0] and want[0] == aid:
            raise ApiError("A card can't be paid from itself", field="card_account_id")
        return None if want == was else want

    def _wanted_splits(self, bid, kind, aid, data):
        """The other accounts a deposit goes into, as asked (data["splits"]: account_id, amount,
        amount_mode, and id for one already there), checked: [(id or None, account, amount, mode)],
        or None when "splits" isn't given. Writes nothing."""
        have = {r["id"] for r in self.q("SELECT id FROM bills WHERE split_of=?", (bid,))} if bid else set()
        wanted = None
        if kind == "deposit" and isinstance(data.get("splits"), list):
            wanted, seen = [], set()
            for n, sp in enumerate(data["splits"]):
                to = int(sp.get("account_id") or 0)
                if not to or to == aid or not self.q1("SELECT 1 FROM accounts WHERE id=?", (to,)):
                    raise ApiError("Choose the other account for each amount", field=f"split_{n}_account")
                if to in seen:
                    raise ApiError("Each account can be listed once", field=f"split_{n}_account")
                self.refuse_physical([to], f"split_{n}_account")
                seen.add(to)
                mode = sp.get("amount_mode") or "fixed"
                if mode not in ("fixed", "average"):
                    raise ApiError("amount_mode must be fixed or average")
                with about(f"split_{n}_amount"):
                    amount = typed_amount(sp.get("amount") or "0", "Amount", "+", "The part deposited into another account can't be negative.")
                if not amount and mode == "fixed":
                    raise ApiError("Enter the amount for each account (or choose Average)", field=f"split_{n}_amount")
                sid = int(sp.get("id") or 0)
                wanted.append((sid if sid in have else None, to, amount, mode))
        return wanted

    def _save_splits(self, bid, kind, wanted):
        """The other accounts a deposit goes into (wanted: from _wanted_splits). Each is a scheduled
        deposit of its own, on the main one's dates; those not listed any more are removed. Without
        "splits", the ones there keep their amounts and follow the main one's schedule."""
        main = self.q1("SELECT * FROM bills WHERE id=?", (bid,))
        if main.get("split_of"):
            return   # (one of the others itself: changed on its own)
        have = {r["id"]: r for r in self.q("SELECT * FROM bills WHERE split_of=?", (bid,))}
        if kind != "deposit":
            self.db.execute("DELETE FROM bills WHERE split_of=?", (bid,))
            return
        if wanted is not None:
            keep = {w[0] for w in wanted if w[0]}
            for old in have:
                if old not in keep:
                    self.db.execute("DELETE FROM bills WHERE id=?", (old,))
        sync = (main["kind"], main["payee"], main["category_id"], main["frequency"], main["next_date"],
                main["anchor_day"], main["memo"], main["active"], main.get("paycheck") or 0, main["average_count"])
        cols_ = "kind=?,payee=?,category_id=?,frequency=?,next_date=?,anchor_day=?,memo=?,active=?,paycheck=?,average_count=?"
        if wanted is None:
            for old in have:
                self.db.execute(f"UPDATE bills SET {cols_} WHERE id=?", sync + (old,))
            return
        for sid, to, amount, mode in wanted:
            if sid:
                self.db.execute(f"UPDATE bills SET {cols_},account_id=?,amount=?,amount_mode=? WHERE id=?",
                                sync + (to, amount, mode, sid))
            else:
                self.db.execute("INSERT INTO bills(kind,payee,category_id,frequency,next_date,anchor_day,memo,active,"
                                "paycheck,average_count,account_id,amount,amount_mode,split_of) "
                                "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)", sync + (to, amount, mode, bid))

    def set_bill_auto(self, bid, auto, auto_enter=False):
        """Mark a scheduled item as happening by itself, and whether to record it in the
        register on its date (only an automatic item can be)."""
        auto = bool(auto)
        with self.lock:
            b = self.q1("SELECT account_id FROM bills WHERE id=?", (bid,))
            if not b:
                raise ApiError("No such scheduled item", 404)
            auto_enter = auto_enter and not self.reminder_only(b)   # (a reminder has no register)
            self.db.execute("UPDATE bills SET auto=?, auto_enter=? WHERE id=?",
                            (int(auto), int(auto and bool(auto_enter)), bid))
            self._commit()
            self.changed()
        return {"auto": auto, "auto_enter": auto and bool(auto_enter)}

    def mark_auto(self, tid):
        """Flag an entry (its transfer partner, and every part of a split payment) as
        recorded automatically."""
        with self.lock:
            r = self.q1("SELECT id, transfer_id, group_id FROM transactions WHERE id=?", (tid,))
            if not r:
                return
            if r["group_id"]:
                ids = [x["id"] for x in self.q("SELECT id FROM transactions WHERE group_id=?", (r["group_id"],))]
                ids += [x["transfer_id"] for x in self.q("SELECT transfer_id FROM transactions WHERE group_id=? "
                                                         "AND transfer_id IS NOT NULL", (r["group_id"],))]
            else:
                ids = [r["id"]] + ([r["transfer_id"]] if r["transfer_id"] else [])
            self.db.execute(f"UPDATE transactions SET auto=1 WHERE id IN ({','.join('?' * len(ids))})", ids)
            self._commit()

    def delete_bill(self, bid):
        with self.lock:
            self.db.execute("DELETE FROM bills WHERE split_of=?", (bid,))
            self.db.execute("DELETE FROM bills WHERE id=?", (bid,))
            self._commit()
            self.changed()

    def _advance_bill(self, b):
        nxt = next_occurrence(dt.date.fromisoformat(b["next_date"]), b["frequency"], b["anchor_day"])
        # (a deposit's other accounts move with it)
        if nxt is None:
            self.db.execute("UPDATE bills SET active=0 WHERE id=? OR split_of=?", (b["id"], b["id"]))
        else:
            self.db.execute("UPDATE bills SET next_date=? WHERE id=? OR split_of=?", (nxt.isoformat(), b["id"], b["id"]))

    def split_bills(self, bid):
        """The other accounts a scheduled deposit goes into, each with what to expect."""
        out = []
        for c in self.q("SELECT * FROM bills WHERE split_of=? AND active=1 ORDER BY id", (bid,)):
            c["expected"] = self.expected_amount(c)
            out.append(c)
        return out

    def record_split(self, child_id, date, amount, tid):
        """One of a deposit's other accounts got its part: kept for its average."""
        self.db.execute("INSERT INTO bill_history(bill_id,date,amount,transaction_id) VALUES(?,?,?,?)",
                        (child_id, date, amount, tid))

    # ----- splitting by category: the remainder model (Mike's design, Package E) ------------
    # A default line (the item's category, or the card's) holds the whole amount; parts for other
    # categories are carved out of it, and whatever is left stays in the default. A default left at
    # 0 isn't entered; one below 0 can't be saved. So the lines always total the amount.
    def carve(self, total, default_cat, split):
        """[(category_id, cents), ...] for an amount (positive cents) and the parts carved out of it:
        the default line first (when anything is left in it), then each part."""
        carved = []
        for ln in split or []:
            if not isinstance(ln, dict) or ln.get("amount") in (None, ""):
                continue
            with about("split"):
                amt = abs(to_cents(ln["amount"], "Amount"))
            if not amt:
                continue
            cat = int(ln.get("category_id") or 0) or None
            if not cat:
                raise ApiError("Choose a category for each part", field="split")
            if not self.q1("SELECT 1 FROM categories WHERE id=?", (cat,)):
                raise ApiError("That category doesn't exist", field="split")
            carved.append((cat, amt))
        left = total - sum(a for _, a in carved)
        if left < 0:
            raise ApiError("The parts add up to more than the amount: take some off before saving", field="split")
        return ([(default_cat, left)] if left else []) + carved

    def _enter_lines(self, tx, lines, sign):
        """One entry, or a split payment when it has several lines (grouped like any split).
        Returns the first line's id."""
        if len(lines) == 1:
            return self.save_transaction(dict(tx, category_id=lines[0][0], amount_cents=sign * lines[0][1]))
        gid = self.q1("SELECT COALESCE(MAX(group_id),0)+1 AS g FROM transactions")["g"]
        ids = [self.save_transaction(dict(tx, category_id=c, amount_cents=sign * a)) for c, a in lines]
        self.db.execute(f"UPDATE transactions SET group_id=? WHERE id IN ({','.join('?' * len(ids))})", [gid] + ids)
        return ids[0]

    def _link_loan_payment(self, b, res):
        """A loan payment entered for its scheduled item: linked like any other kind (its history,
        and deleting it makes the occurrence due again). Recorded before the schedule moves on."""
        if res and res.get("ids"):
            self.db.execute("INSERT INTO bill_history(bill_id,date,amount,transaction_id) VALUES(?,?,?,?)",
                            (b["id"], self.q1("SELECT date FROM transactions WHERE id=?", (res["ids"][0],))["date"],
                             res.get("total") or 0, res["ids"][0]))

    def _mark_paid(self, b, data):
        """A reminder-only bill's Enter: what was paid and when goes into its history (its average reads
        it) and the schedule moves on. No entry, in any account, except where what it pays is an account
        here: a loan payment's principal and escrow (see loans.pay_outside), and a transfer's arrival in a
        card (see pays_card_here). The record points at them. Undo takes it all back. Returns the entry's
        id, if there is one."""
        if b["kind"] == "loan":
            from . import loans
            date = parse_date(data.get("date") or b["next_date"], "Date").isoformat()
            res = loans.pay_outside(self, b["loan_account_id"], dict(data, date=date))
            return self._record_paid(b, date, res["total"], res["principal_id"] or res["escrow_id"],
                                     res["escrow_id"] if res["principal_id"] else None)
        amount = typed_amount(data["amount"], "Amount", *KIND_SIGN.get(b["kind"], (None, None))) \
            if data.get("amount") not in (None, "") else self.expected_amount(b)
        if not amount:
            raise ApiError("Enter the amount for this time", field="amount")
        date = parse_date(data.get("date") or b["next_date"], "Date").isoformat()
        tid = None
        if self.pays_card_here(b):   # (between two currencies, what usually arrives is what the card gets)
            tid = self.save_transaction({"account_id": b["to_account_id"], "date": date, "payee": b["payee"], "memo": b["memo"],
                                         "amount_cents": b["received"] or amount})
        return self._record_paid(b, date, amount, tid, by_hand=True)

    def pay_nothing(self, bid, date):
        """This occurrence is settled with no payment (its card's statement was recorded with it): a record of
        $0 paid, no entry, and the schedule moves on."""
        with self.atomic():
            b = self.q1("SELECT * FROM bills WHERE id=?", (bid,))
            if not b:
                raise ApiError("No such bill", 404)
            self._record_paid(b, parse_date(date or b["next_date"], "Date").isoformat(), 0)

    def _record_paid(self, b, date, amount, tid=None, escrow=None, by_hand=False):
        """by_hand: no money left an account here, so budgets by schedule never count it, entry or not."""
        hid = self.db.execute("INSERT INTO bill_history(bill_id,date,amount,transaction_id,escrow_tx_id,by_hand) VALUES(?,?,?,?,?,?)",
                              (b["id"], date, amount, tid, escrow, int(by_hand or not tid))).lastrowid
        self._advance_bill(b)
        self.changed()
        self._log_row("bill", b["id"], b, dict(self._snap("bills", b["id"]), _paid=hid),
                      f"{'Marked paid' if amount else 'No payment this time'}: {b['payee'] or b['kind'].title()} · {amount / 100:,.2f} · {date}")
        return tid

    def enter_bill(self, bid, data=None):
        """Record this occurrence of a bill as a transaction and move to the next date. A bill or
        deposit can be split by category this time (data["split"]: the parts carved out of its own
        category, see carve); the item itself stays one category, and remembers the split's
        categories for next time."""
        data = data or {}
        with self.atomic():
            b = self.q1("SELECT * FROM bills WHERE id=?", (bid,))
            if not b:
                raise ApiError("No such bill", 404)
            if self.reminder_only(b):
                return self._mark_paid(b, data)
            split = [x for x in (data.get("split") or []) if isinstance(x, dict) and x.get("amount") not in (None, "")]
            if split and (b["kind"] not in ("bill", "deposit") or b.get("paycheck") or b.get("x_link_id")):
                raise ApiError("Only a bill or a deposit is split by category (not a transfer, a card or loan "
                               "payment, or a paycheck)", field="split")
            if b["kind"] == "loan":
                # Loan payment: split into principal / interest / escrow.
                from . import loans
                pay = dict(data)
                pay.setdefault("date", b["next_date"])
                pay.setdefault("account_id", b["account_id"])
                res = loans.pay(self, b["loan_account_id"], pay)
                self._link_loan_payment(b, res)
                self._advance_bill(b)
                self.changed()
                return res["ids"][0]
            if b.get("x_link_id"):
                raise ApiError("This transfer reaches another environment; record it from the Bills page")
            # A bill or deposit can land in another account this once (Mike: a paycheck deposited
            # to Savings one month). It still counts as this item's (its history and average), and
            # the item's own account (what Looking ahead projects) stays as it is.
            acct = b["account_id"]
            if b["kind"] in ("bill", "deposit") and data.get("account_id") not in (None, ""):
                acct = int(data["account_id"])
                if not self.q1("SELECT 1 FROM accounts WHERE id=?", (acct,)):
                    raise ApiError("Choose the account it went into", field="account_id")
            label = "Take-home pay" if b.get("paycheck") else "Amount"   # (the record dialog's own label)
            amount = typed_amount(data["amount"], label, *KIND_SIGN.get(b["kind"], (None, None))) if data.get("amount") not in (None, "") \
                else self.expected_amount(b)
            if b["kind"] == "deposit" and not data.get("plain") and not data.get("take_home"):
                # A paycheck that has had a paystub: a copy of the latest one (same lines).
                from . import paystubs
                given = typed_amount(data["amount"], label, *KIND_SIGN.get(b["kind"], (None, None))) if data.get("amount") not in (None, "") else None
                res = paystubs.copy_for_bill(self, b, data.get("date") or b["next_date"], given, acct)
                if res:
                    return res["ids"][0]
            if not amount:
                raise ApiError("Enter the amount for this time")
            tx = {"account_id": acct, "date": data.get("date") or b["next_date"],
                  "payee": b["payee"], "memo": b["memo"], "number": data.get("number") or "",
                  "amount_cents": amount if b["kind"] == "deposit" else -amount,
                  "category_id": b["category_id"]}
            if b["kind"] == "transfer":
                tx["transfer_account_id"] = b["to_account_id"]
                # Between two currencies: what arrived this time, or what usually arrives.
                tx["received"] = data.get("received") if data.get("received") not in (None, "") else \
                    (f"{b['received'] / 100:.2f}" if b.get("received") else None)
            # Everything typed is checked before anything is written (audit card 13): the split, and
            # each other account's part of a deposit.
            lines = self.carve(amount, b["category_id"], split) if split else None
            parts = []
            if b["kind"] == "deposit":
                given = data.get("splits") if isinstance(data.get("splits"), dict) else {}
                for c in self.split_bills(b["id"]):
                    v = given.get(str(c["id"]), given.get(c["id"]))
                    with about(f"split_{c['id']}"):
                        part = typed_amount(v, "Amount", "+", "The part deposited into another account can't be negative.") if v not in (None, "") else c["expected"]
                    if part:
                        parts.append((c, part))
            if split:
                tid = self._enter_lines(tx, lines, 1 if b["kind"] == "deposit" else -1)
                # (the parts' categories, offered again next time with blank amounts)
                cats = [c for c in dict.fromkeys(int(x.get("category_id") or 0) for x in split) if c]
                self.db.execute("UPDATE bills SET split_cats=? WHERE id=?", (json.dumps(cats), b["id"]))
            else:
                tid = self.save_transaction(tx)
            if b["kind"] == "deposit" and b.get("paycheck"):
                # A paycheck with only its take-home pay (for now): paystub details can follow.
                self.db.execute("UPDATE transactions SET paycheck=1 WHERE id=?", (tid,))
            # Remember what was actually paid: bills whose amount varies average these.
            self.db.execute("INSERT INTO bill_history(bill_id,date,amount,transaction_id) VALUES(?,?,?,?)",
                            (b["id"], tx["date"], amount, tid))
            # A deposit into more than one account: each other account gets its part (what was
            # entered for it this time, else what's expected), on the same date.
            if parts:
                from .paystubs import SPLIT_LABEL
                for c, part in parts:
                    memo = (SPLIT_LABEL + (f" · {b['memo']}" if b["memo"] else "")) if b.get("paycheck") else b["memo"]
                    ctid = self.save_transaction({"account_id": c["account_id"], "date": tx["date"], "payee": b["payee"],
                                                  "memo": memo, "amount_cents": part, "category_id": c["category_id"]})
                    self.record_split(c["id"], tx["date"], part, ctid)
            self._advance_bill(b)
            self.changed()
        return tid

    def skip_bill(self, bid):
        with self.lock:
            b = self.q1("SELECT * FROM bills WHERE id=?", (bid,))
            if not b:
                raise ApiError("No such bill", 404)
            self._advance_bill(b)
            self._commit()
            self.changed()

    def upcoming(self, days=31):
        """Each bill occurrence from overdue up to `days` ahead."""
        end = today() + dt.timedelta(days=days)
        out = []
        for b in self.bills():
            d = dt.date.fromisoformat(b["next_date"])
            # (every occurrence up to the window's end, even a daily item's: only a guard)
            cap = max(0, (end - d).days) + 2
            n = 0
            while d and d <= end and n < cap:
                # Overdue is about this date, not the bill as a whole.
                out.append({**b, "date": d.isoformat(), "first": n == 0, "overdue": d < today()})
                d = next_occurrence(d, b["frequency"], b["anchor_day"])
                n += 1
        out.sort(key=lambda r: (r["date"], r["payee"]))
        return out

    def forecast(self, days=90):
        """Each account's balance day by day for `days` ahead, from its balance at the end of
        today ("now"), plus the entries already in its register for later dates, each on its own
        date, plus every scheduled bill, deposit, transfer and loan payment not entered yet (not
        one that only reminds: it moves no money here), at its expected amount (bills whose amount
        varies use their running average). Overdue items count today. An occurrence already entered isn't counted again: entering one moves its
        schedule on, and an occurrence whose own date is already in its history is left out."""
        days = max(7, min(366, int(days)))
        t = today()
        ts, end = t.isoformat(), (t + dt.timedelta(days=days)).isoformat()
        accs = [a for a in self.accounts(include_closed=False) if not a["details_only"]]
        bal = {a["id"]: self.balance_on(a["id"], ts) for a in accs}
        now = dict(bal)
        currency = {r["id"]: r["currency"] for r in self.q("SELECT id, currency FROM accounts")}
        moves = {}  # day index -> list of (account_id, cents)
        events = []
        # (an account opened after today: its opening balance counts from its opening date)
        for a in self.q("SELECT id, opening_balance, opening_date FROM accounts WHERE opening_date>? AND opening_date<=?",
                        (ts, end)):
            if a["id"] in bal and a["opening_balance"]:
                moves.setdefault((dt.date.fromisoformat(a["opening_date"]) - t).days, []).append(
                    (a["id"], a["opening_balance"]))
        # Entries already in the registers, dated after today: each on its own day (a transfer
        # moves both of its accounts, each side being an entry of its own account).
        entered = {}   # one event per entry (a split or a paystub is one, a transfer is its paying side)
        for x in self.q("SELECT t.id, t.account_id, t.date, t.amount, t.payee, t.group_id, t.transfer_id, "
                        "o.account_id AS other_id FROM transactions t LEFT JOIN transactions o ON o.id=t.transfer_id "
                        "WHERE t.date>? AND t.date<=? ORDER BY t.date, t.id", (ts, end)):
            if x["account_id"] not in bal:
                continue
            i = (dt.date.fromisoformat(x["date"]) - t).days
            moves.setdefault(i, []).append((x["account_id"], x["amount"]))
            if x["transfer_id"] and x["amount"] > 0 and x["other_id"] in bal:
                continue   # (shown with its paying side)
            key = ("g", x["group_id"]) if x["group_id"] else ("t", x["id"])
            if key in entered:
                entered[key]["amount"] += x["amount"]
                continue
            to = x["other_id"] if x["transfer_id"] and x["other_id"] in bal else None
            entered[key] = {"date": x["date"], "payee": x["payee"] or ("Transfer" if x["transfer_id"] else "Entry"),
                            "kind": "transfer" if to else ("deposit" if x["amount"] > 0 else "bill"),
                            "account_id": x["account_id"], "account_name": "", "to_account_id": to,
                            "amount": x["amount"], "x_link_id": None, "x_dir": None,
                            "estimated": False, "overdue": False, "entered": True}
        names = {a["id"]: a["name"] for a in accs}
        for e in entered.values():
            e["account_name"] = names.get(e["account_id"], "")
        events += entered.values()
        # Occurrences already entered (by their own date), in case a schedule was set back.
        done = {(h["bill_id"], h["date"]) for h in self.q(
            "SELECT h.bill_id, h.date FROM bill_history h JOIN transactions x ON x.id=h.transaction_id WHERE h.date>?", (ts,))}
        for o in self.upcoming(days):
            if o["reminder"] or (o["id"], o["date"]) in done:
                continue
            d = max(dt.date.fromisoformat(o["date"]), t)
            i = (d - t).days
            amt = o["amount"]
            if o["kind"] == "deposit" or (o.get("x_link_id") and o.get("x_dir") == "in"):
                parts = [(o["account_id"], amt)]
            elif o.get("x_link_id"):   # out to an account in another environment
                parts = [(o["account_id"], -amt)]
            elif o["kind"] == "transfer":
                # (between two currencies, what usually arrives, as entering it credits; audit card 27)
                a, b = currency.get(o["account_id"]), currency.get(o["to_account_id"])
                parts = [(o["account_id"], -amt), (o["to_account_id"], o["received"] if a != b and o.get("received") else amt)]
            else:  # bill or loan payment (the loan's own balance isn't projected)
                parts = [(o["account_id"], -amt)]
            for aid, c in parts:
                if aid in bal:
                    moves.setdefault(i, []).append((aid, c))
            events.append({"date": d.isoformat(), "payee": o["payee"] or o["kind"].title(), "kind": o["kind"],
                           "account_id": o["account_id"], "account_name": o["account_name"],
                           "to_account_id": o.get("to_account_id") if o["kind"] == "transfer" and not o.get("x_link_id") else None,
                           "amount": amt if (o["kind"] == "deposit" or o.get("x_dir") == "in") else -amt,
                           "x_link_id": o.get("x_link_id"), "x_dir": o.get("x_dir"),
                           "estimated": o.get("amount_mode") == "average", "overdue": o["overdue"]})
        series = {aid: [] for aid in bal}
        for i in range(days + 1):
            for aid, c in moves.get(i, []):
                bal[aid] += c
            for aid in bal:
                series[aid].append(bal[aid])
        out = []
        for a in accs:
            s = series[a["id"]]
            low = min(range(len(s)), key=lambda k: s[k])
            # Today's balance before anything due today counts too.
            n = now[a["id"]]
            low_val, low_day = (n, 0) if n < s[low] else (s[low], low)
            out.append({"id": a["id"], "name": a["name"], "type": a["type"], "liability": a["liability"],
                        "now": n, "end": s[-1], "low": low_val,
                        "low_date": (t + dt.timedelta(days=low_day)).isoformat(), "series": s,
                        "has_activity": any(aid == a["id"] for i in moves for aid, _ in moves[i])})
        events.sort(key=lambda e: (e["date"], not e.get("entered"), e["payee"] or ""))
        return {"start": t.isoformat(), "days": days, "accounts": out, "events": events}

    # ----- budget --------------------------------------------------------
    def set_budget(self, items):
        with self.lock:
            for it in items:
                cid = int(it["category_id"])
                amt = typed_amount(it.get("amount"), None, "+", "A budget amount can't be negative.")
                self.db.execute("INSERT INTO budget(category_id,amount) VALUES(?,?) "
                                "ON CONFLICT(category_id) DO UPDATE SET amount=excluded.amount", (cid, amt))
                if "in_budget" in it:
                    self.db.execute("UPDATE categories SET in_budget=? WHERE id=?",
                                    (int(bool(it["in_budget"])), cid))
            self._commit()
            self.changed()

    def _actuals(self, start, end):
        """Category id -> signed total of non-transfer transactions in the range."""
        return {r["category_id"]: r["s"] for r in self.q(
            "SELECT category_id, SUM(fx(amount, account_id)) s FROM transactions WHERE transfer_id IS NULL "
            "AND category_id IS NOT NULL AND date>=? AND date<=? GROUP BY category_id", (start, end)) if r["s"] is not None}

    def category_totals(self, start, end, account_ids=None, exclude_group_ids=None):
        """Non-transfer totals per category in a date range, by name, so another
        environment can match them to its own categories (for shared accounts).
        Lines of the payment groups given are left out (a loan line counts them)."""
        extra, ids = self._acct_filter(account_ids)
        if exclude_group_ids:
            extra += f" AND COALESCE(t.group_id,0) NOT IN ({','.join('?' * len(exclude_group_ids))})"
            ids = ids + list(exclude_group_ids)
        rows = self.q("SELECT c.id, c.name, c.kind, p.name AS parent_name, COALESCE(SUM(fx(t.amount, t.account_id)),0) AS s "
                      "FROM transactions t JOIN categories c ON c.id=t.category_id "
                      "LEFT JOIN categories p ON p.id=c.parent_id WHERE t.transfer_id IS NULL "
                      "AND t.date>=? AND t.date<=?" + extra + " GROUP BY c.id", [start, end] + ids)
        # Paystubs count at their take-home pay (as in this file's own budget).
        sums = {r["id"]: r["s"] for r in rows}
        for cid, v in self._paystub_shift(start, end, account_ids).items():
            sums[cid] = sums.get(cid, 0) + v
        cats = {c["id"]: c for c in self.categories()}
        return [{"name": cats[cid]["name"], "parent_name": cats[cid]["parent_name"] if cats[cid]["parent_id"] else None,
                 "kind": cats[cid]["kind"], "total": v} for cid, v in sums.items() if v and cid in cats]

    @staticmethod
    def month_range(month=None):
        m = month or today().strftime("%Y-%m")
        y, mo = int(m[:4]), int(m[5:7])
        return m, dt.date(y, mo, 1), dt.date(y, mo, calendar.monthrange(y, mo)[1])

    def _scheduled_rows(self, month=None, account_ids=None):
        """(category id, kind, cents) for each bill or deposit occurrence in a month:
        those already entered (at the amount entered) and those still to come,
        overdue ones included (at the expected amount). Positive amounts. Not one that only
        reminds, nor a payment with no entry here: no money moved."""
        m, start, end = self.month_range(month)
        extra, ids = self._acct_filter(account_ids, "b.account_id")
        out = [(r["category_id"], r["kind"], r["amount"]) for r in self.q(
            "SELECT b.category_id, b.kind, h.amount FROM bill_history h JOIN bills b ON b.id=h.bill_id "
            "WHERE b.kind IN ('bill','deposit') AND b.account_id IS NOT NULL AND h.by_hand=0 "
            "AND b.category_id IS NOT NULL AND h.date>=? AND h.date<=?" + extra,
            [start.isoformat(), end.isoformat()] + ids)]
        for b in self.bills():
            if b["reminder"] or b["kind"] not in ("bill", "deposit") or not b["category_id"]:
                continue
            if account_ids is not None and b["account_id"] not in ids:
                continue
            d, n = dt.date.fromisoformat(b["next_date"]), 0
            while d and d <= end and n < 400:
                if d >= start:
                    out.append((b["category_id"], b["kind"], b["amount"]))
                d = next_occurrence(d, b["frequency"], b["anchor_day"])
                n += 1
        return out

    def loan_lines(self, month=None, from_account_ids=None):
        """One budget line per loan: the whole of each payment made in the month
        (principal, interest and escrow, as the money left the paying account) and
        what's expected (those payments plus the scheduled ones still to come).
        `from_account_ids` limits it to payments from those accounts (shared ones).
        group_ids: the payments whose interest/escrow lines this line already counts."""
        m, start, end = self.month_range(month)
        s, e = start.isoformat(), end.isoformat()
        out = []
        for loan in self.q("SELECT l.account_id, a.name, a.closed FROM loans l JOIN accounts a ON a.id=l.account_id"):
            aid = loan["account_id"]
            rows = self.q("SELECT p.id, p.account_id, p.amount, p.group_id FROM transactions p "
                          "JOIN transactions q ON q.id=p.transfer_id WHERE q.account_id=? AND p.account_id<>? "
                          # (a down payment and a balance rolled into another loan aren't payments)
                          "AND p.part IS NULL AND p.amount<0 AND p.date>=? AND p.date<=?", (aid, aid, s, e))
            if from_account_ids is not None:
                rows = [r for r in rows if r["account_id"] in from_account_ids]
            paid = -sum(r["amount"] for r in rows)
            gids = sorted({r["group_id"] for r in rows if r["group_id"]})
            if gids:
                marks = ",".join("?" * len(gids))
                principal_ids = [r["id"] for r in rows]
                pmarks = ",".join("?" * len(principal_ids))
                paid += -self.q1(f"SELECT COALESCE(SUM(amount),0) s FROM transactions WHERE group_id IN ({marks}) "
                                 f"AND id NOT IN ({pmarks}) AND amount<0", gids + principal_ids)["s"]
            upcoming = 0
            bill = None if loan["closed"] else self.q1(
                "SELECT * FROM bills WHERE kind='loan' AND loan_account_id=? AND active=1", (aid,))
            if bill and not self.reminder_only(bill) and (from_account_ids is None or bill["account_id"] in from_account_ids):
                d, n = dt.date.fromisoformat(bill["next_date"]), 0
                while d and d <= end and n < 400:
                    if d >= start:
                        upcoming += bill["amount"]
                    d = next_occurrence(d, bill["frequency"], bill["anchor_day"])
                    n += 1
            if paid or upcoming:
                out.append({"loan_account_id": aid, "name": f"Loan payment: {loan['name']}",
                            "actual": paid, "scheduled": paid + upcoming, "group_ids": gids})
        return out

    def schedule_lines(self, month=None, account_ids=None):
        """The budget by scheduled items, for people who don't track categories: one
        line per bill, deposit, transfer and loan payment, with what it's expected
        to come to this month (entered already plus still to come) and what was
        entered from the schedule so far. `side`: in (deposits), out (bills, loan
        payments, transfers paying a credit card or loan) or move (transfers between
        your own accounts, e.g. to savings, which aren't spending).
        One that only reminds isn't listed, nor is a payment with no entry here counted: no money moved.
        `account_ids` limits it to items of those accounts (shared ones)."""
        m, start, end = self.month_range(month)
        s, e = start.isoformat(), end.isoformat()
        hist = {r["bill_id"]: r for r in self.q(
            "SELECT bill_id, SUM(amount) s, COUNT(*) n FROM bill_history WHERE by_hand=0 AND date>=? AND date<=? GROUP BY bill_id", (s, e))}
        active = [b for b in self.bills() if not b["reminder"]]
        seen = {b["id"] for b in active}
        gone = [dict(b, amount=0, next_date="9999-12-31") for b in self.q(
            "SELECT b.*, a.name AS account_name, ta.name AS to_account_name FROM bills b "
            "JOIN accounts a ON a.id=b.account_id LEFT JOIN accounts ta ON ta.id=b.to_account_id "
            "WHERE b.active=0") if b["id"] in hist and b["id"] not in seen]
        liab = {a["id"]: a["liability"] for a in self.accounts(include_closed=True)}
        loans = {ln["loan_account_id"]: ln for ln in self.loan_lines(m, account_ids)}
        # Entries typed into a register rather than entered from the schedule still
        # count for the item they match: same account and payee (a transfer: same
        # accounts), money in the same direction. Each entry counts for one item.
        loose = self.q("SELECT t.id, t.account_id, t.payee, t.amount, t.transfer_id, t.group_id, q.account_id AS other "
                       "FROM transactions t LEFT JOIN transactions q ON q.id=t.transfer_id "
                       "WHERE t.date>=? AND t.date<=? AND t.id NOT IN "
                       "(SELECT transaction_id FROM bill_history WHERE transaction_id IS NOT NULL) "
                       "ORDER BY t.date, t.id", (s, e))
        # A paystub is one paycheck: one deposit of its net pay (its first entry stands
        # for it; its other parts aren't separate entries). One already counted through
        # the schedule (its first entry in the bill history) drops out entirely.
        # (what reached its account: a part deposited into another account is a move between
        # my own accounts here)
        from . import paystubs
        stubs = {p["group_id"]: paystubs.deposit_of(p["net"], json.loads(p["lines"] or "{}").get("lines", []))
                 for p in self.q("SELECT group_id, net, lines FROM paystubs WHERE date>=? AND date<=?", (s, e))}
        firsts = {g: self.q1("SELECT MIN(id) m FROM transactions WHERE group_id=?", (g,))["m"] for g in stubs}
        loose = [dict(t, amount=stubs[t["group_id"]], transfer_id=None) if t["group_id"] in stubs else t
                 for t in loose if t["group_id"] not in stubs or t["id"] == firsts[t["group_id"]]]
        used = set()

        def typed_in(b):
            payee = (b["payee"] or "").strip().lower()
            got = []
            for t in loose:
                if t["id"] in used or t["account_id"] != b["account_id"]:
                    continue
                same_payee = bool(payee) and (t["payee"] or "").strip().lower() == payee
                if b["kind"] == "deposit":
                    ok = same_payee and t["amount"] > 0 and not t["transfer_id"]
                elif b["kind"] == "bill":
                    ok = same_payee and t["amount"] < 0 and not t["transfer_id"]
                elif b["kind"] == "transfer" and not b.get("x_link_id"):
                    ok = t["amount"] < 0 and t["other"] == b.get("to_account_id") and \
                        (same_payee or -t["amount"] == b["amount"])
                else:
                    ok = False
                if ok:
                    got.append(t)
            for t in got:
                used.add(t["id"])
            return sum(abs(t["amount"]) for t in got), len(got)

        out = []
        for b in active + gone:
            if account_ids is not None and b["account_id"] not in account_ids and b.get("to_account_id") not in account_ids:
                continue
            upcoming, overdue, d, n = 0, 0, dt.date.fromisoformat(b["next_date"]), 0
            while d and d <= end and n < 400:
                if d >= start:
                    upcoming += 1
                    overdue += d < today()
                d = next_occurrence(d, b["frequency"], b["anchor_day"])
                n += 1
            if b["kind"] == "loan":
                ln = loans.get(b.get("loan_account_id"))
                actual, entered = (ln["actual"], len(ln["group_ids"]) or (1 if ln["actual"] else 0)) if ln else (0, 0)
            else:
                h = hist.get(b["id"])
                actual, entered = (h["s"], h["n"]) if h else (0, 0)
                more, k = typed_in(b)
                actual += more
                entered += k
                # A typed entry for a date the schedule still shows as overdue is that date.
                upcoming -= min(k, overdue)
            if b["kind"] == "deposit":
                side = "in"
            elif b["kind"] in ("bill", "loan"):
                side = "out"
            elif b.get("x_link_id"):
                side = "move"
            else:
                side = "out" if liab.get(b.get("to_account_id")) else "move"
            expected = actual + upcoming * b["amount"]
            if not expected and not actual:
                continue
            out.append({"bill_id": b["id"], "payee": b["payee"] or ("Transfer" if b["kind"] == "transfer" else b["kind"].title()),
                        "kind": b["kind"], "side": side, "account_name": b["account_name"],
                        "to_account_name": b.get("to_account_name") or b.get("x_label") or "",
                        "frequency": b["frequency"], "last_day": bool(b.get("last_day")),
                        "auto": bool(b.get("auto")), "auto_enter": bool(b.get("auto_enter")),
                        "amount_mode": b.get("amount_mode"),
                        "expected": expected, "actual": actual, "entered": entered, "to_come": upcoming,
                        "x_dir": b.get("x_dir"), "x_pair": b.get("x_pair")})
        out.sort(key=lambda r: (r["side"], -r["expected"], r["payee"].lower()))
        return out

    def card_charges(self, month=None, account_ids=None):
        """For cards whose details say "track purchases": what was charged in the month
        (less refunds), what the card owes, and its next scheduled payment. Charges are
        money you'll pay later, so the scheduled-items budget shows them as pending
        rather than counting them: the card payment is what counts."""
        m, start, end = self.month_range(month)
        s, e = start.isoformat(), end.isoformat()
        out = []
        for a in self.accounts(include_closed=False):
            if a["type"] not in self.CARD_TYPES or not a["details"].get("track_purchases"):
                continue
            if account_ids is not None and a["id"] not in account_ids:
                continue
            r = self.q1("SELECT COALESCE(SUM(CASE WHEN amount<0 THEN -amount END),0) AS charged, "
                        "COALESCE(SUM(CASE WHEN amount>0 THEN amount END),0) AS credits, COUNT(*) AS n "
                        "FROM transactions WHERE account_id=? AND transfer_id IS NULL AND xlink_id IS NULL "
                        # (a payment marked paid, its paying account deleted, isn't a refund)
                        "AND id NOT IN (SELECT transaction_id FROM bill_history WHERE by_hand=1 AND transaction_id IS NOT NULL) "
                        "AND date>=? AND date<=?", (a["id"], s, e))
            bill = next((b for b in self.bills() if b.get("card_account_id") == a["id"]), None)
            limit = a["details"].get("credit_limit")
            out.append({"account_id": a["id"], "name": a["name"], "charged": r["charged"], "credits": r["credits"],
                        "count": r["n"], "owed": max(0, -a["balance"]),
                        "available": (limit + a["balance"]) if limit else None,
                        "due_day": a["details"].get("due_day"),
                        "next_payment_date": bill["next_date"] if bill else None,
                        "next_payment": bill["amount"] if bill else None})
        return out

    def entered_ahead(self, month=None, account_ids=None):
        """Scheduled items already recorded with a date after this month (entered early,
        or with a later date by mistake): they count in their own month, so the
        Budget names them. Only asked for the current month; looks two months on."""
        m, start, end = self.month_range(month)
        until = (end + dt.timedelta(days=62)).isoformat()
        e = end.isoformat()
        extra, ids = self._acct_filter(account_ids, "b.account_id")
        out = [{"payee": r["payee"], "date": r["date"], "amount": r["amount"], "account_id": r["account_id"],
                "kind": r["kind"]} for r in self.q(
            "SELECT b.payee, b.kind, h.date, h.amount, t.account_id FROM bill_history h JOIN bills b ON b.id=h.bill_id "
            "LEFT JOIN transactions t ON t.id=h.transaction_id WHERE b.kind<>'loan' AND h.by_hand=0 AND h.date>? AND h.date<=?" + extra,
            [e, until] + ids)]
        # Loan payments (linked to their schedule too, but counted here): the whole payment, one row each.
        extra, ids = self._acct_filter(account_ids, "p.account_id")
        for r in self.q("SELECT p.group_id, p.date, p.payee, p.account_id, p.id FROM transactions p "
                        "JOIN transactions q ON q.id=p.transfer_id JOIN loans l ON l.account_id=q.account_id "
                        "WHERE p.amount<0 AND p.date>? AND p.date<=?" + extra, [e, until] + ids):
            amt = -self.q1("SELECT COALESCE(SUM(amount),0) s FROM transactions WHERE "
                           + ("group_id=? AND amount<0" if r["group_id"] else "id=?"),
                           (r["group_id"] or r["id"],))["s"]
            out.append({"payee": r["payee"], "date": r["date"], "amount": amt, "account_id": r["account_id"],
                        "kind": "loan", "group_id": r["group_id"]})
        out.sort(key=lambda r: (r["date"], r["payee"]))
        return out

    @staticmethod
    def schedule_budget(month, lines):
        """Totals for the scheduled-items budget, shaped like the category budget's so
        the Home card can show either."""
        m, start, end = Store.month_range(month)
        tot = lambda side, k: sum(r[k] for r in lines if r["side"] == side)
        rows = [{**r, "name": r["payee"], "item_kind": r["kind"],
                 "kind": {"in": "income", "out": "expense", "move": "move"}[r["side"]],
                 "budget": r["expected"]} for r in lines]
        return {"mode": "schedule", "month": m, "rows": rows,
                "income_budget": tot("in", "expected"), "income_actual": tot("in", "actual"),
                "expense_budget": tot("out", "expected"), "expense_actual": tot("out", "actual"),
                "moved_budget": tot("move", "expected"), "moved_actual": tot("move", "actual"),
                "days_in_month": end.day,
                "day_of_month": min(today().day, end.day) if today().strftime("%Y-%m") == m
                else (end.day if m < today().strftime("%Y-%m") else 0)}

    def _paystub_shift(self, start, end, account_ids=None):
        """Category id -> change that makes each paystub in the range count in the budget
        as one income of its net pay (in its net pay category) instead of gross pay
        less each tax: budgets are planned around take-home pay."""
        extra, ids = self._acct_filter(account_ids, "account_id")
        stubs = self.q("SELECT group_id, net, net_category_id FROM paystubs WHERE date>=? AND date<=?" + extra,
                       [start, end] + ids)
        shift = {cid: -v for cid, v in self._group_category_sums({p["group_id"] for p in stubs}).items()}
        for p in stubs:
            if p["net_category_id"] and p["net"]:
                shift[p["net_category_id"]] = shift.get(p["net_category_id"], 0) + p["net"]
        return shift

    def _group_category_sums(self, group_ids):
        """Category id -> signed total of the category lines in these payment groups."""
        if not group_ids:
            return {}
        marks = ",".join("?" * len(group_ids))
        return {r["category_id"]: r["s"] for r in self.q(
            f"SELECT category_id, SUM(amount) s FROM transactions WHERE group_id IN ({marks}) "
            "AND transfer_id IS NULL AND category_id IS NOT NULL GROUP BY category_id", list(group_ids))}

    def scheduled_totals(self, month=None, account_ids=None):
        """Scheduled bills and deposits for a month per category, by name, so another
        environment can match them to its own categories (for shared accounts)."""
        cats = {c["id"]: c for c in self.categories()}
        sums = {}
        for cid, kind, amt in self._scheduled_rows(month, account_ids):
            sums[(cid, kind)] = sums.get((cid, kind), 0) + amt
        return [{"name": cats[cid]["name"], "parent_name": cats[cid]["parent_name"] if cats[cid]["parent_id"] else None,
                 "kind": cats[cid]["kind"], "sched_kind": kind, "total": v}
                for (cid, kind), v in sums.items() if cid in cats and v]

    def budget(self, month=None, shared=None, shared_scheduled=None, shared_loans=None):
        """Budget vs actual for one month (YYYY-MM). `shared` adds category totals from
        accounts shared into this environment (category_totals of their own files):
        each counts toward this file's category of the same name, or failing that its
        main category; what still has no budget line here is listed apart.

        Each line expects the amount typed for it, or, left at 0, what the schedule
        holds for that month: deposits for income, bills for spending, whether
        already entered or still to come (`shared_scheduled`: the same for shared
        accounts, from scheduled_totals)."""
        m, start, end = self.month_range(month)
        cats = self.categories()
        amounts = {r["category_id"]: r["amount"] for r in self.q("SELECT * FROM budget")}
        actual = self._actuals(start.isoformat(), end.isoformat())
        # Loan payments get a line each (the whole payment); their interest and escrow
        # lines then don't count again under their categories.
        loans = self.loan_lines(m)
        for cid, v in self._group_category_sums({g for ln in loans for g in ln["group_ids"]}).items():
            actual[cid] = actual.get(cid, 0) - v
        # Paystubs count at their take-home pay.
        for cid, v in self._paystub_shift(start.isoformat(), end.isoformat()).items():
            actual[cid] = actual.get(cid, 0) + v
        from_shared = {}
        by_full = {c["full_name"].lower(): c for c in cats}
        by_main = {c["name"].lower(): c for c in cats if not c["parent_id"]}
        by_id = {c["id"]: c for c in cats}

        def match(s):
            full = (f"{s['parent_name']} : {s['name']}" if s["parent_name"] else s["name"]).lower()
            c = by_full.get(full) or by_main.get((s["parent_name"] or s["name"]).lower())
            return c if c and c["kind"] == s["kind"] else None

        loose = []
        for s in shared or []:
            c = match(s)
            if c:
                actual[c["id"]] = actual.get(c["id"], 0) + s["total"]
                from_shared[c["id"]] = from_shared.get(c["id"], 0) + s["total"]
            else:
                loose.append(s)
        # What the schedule holds this month, per category (only deposits count as
        # income and only bills as spending).
        fits = {"deposit": "income", "bill": "expense"}
        scheduled = {}
        for cid, kind, amt in self._scheduled_rows(m):
            if cid in by_id and by_id[cid]["kind"] == fits[kind]:
                scheduled[cid] = scheduled.get(cid, 0) + amt
        for s in shared_scheduled or []:
            c = match(s)
            if c and c["kind"] == fits.get(s["sched_kind"]):
                scheduled[c["id"]] = scheduled.get(c["id"], 0) + s["total"]
        # Budget lines: anything with an amount, every main category marked for the
        # budget, a marked subcategory only when its main category isn't a line, and
        # anything scheduled whose main category isn't a line.
        budgeted_ids = {c["id"] for c in cats if amounts.get(c["id"])}
        budgeted_ids |= {c["id"] for c in cats if c["in_budget"] and not c["parent_id"]}
        budgeted_ids |= {c["id"] for c in cats if c["in_budget"] and c["parent_id"]
                         and c["parent_id"] not in budgeted_ids}
        budgeted_ids |= {cid for cid in scheduled if by_id[cid]["parent_id"] not in budgeted_ids}
        children = {}
        for c in cats:
            if c["parent_id"]:
                children.setdefault(c["parent_id"], []).append(c["id"])
        rows = []
        counted = set()   # categories whose amounts landed on a budget line
        for c in cats:
            if c["kind"] == "none" or c["id"] not in budgeted_ids:
                continue
            ids = [c["id"]] + [ch for ch in children.get(c["id"], []) if ch not in budgeted_ids]
            counted.update(ids)
            # A main category also counts subcategories that have no budget line of their own.
            spent = sum(actual.get(i, 0) for i in ids)
            shared_part = sum(from_shared.get(i, 0) for i in ids)
            sched = sum(scheduled.get(i, 0) for i in ids)
            sign = -1 if c["kind"] == "expense" else 1
            typed = amounts.get(c["id"], 0)
            rows.append({"category_id": c["id"], "name": c["full_name"], "kind": c["kind"],
                         "budget": typed or sched, "typed": typed, "scheduled": sched,
                         "from_schedule": not typed and sched > 0, "actual": sign * spent,
                         "shared": sign * shared_part, "in_budget": c["in_budget"]})
        for ln, is_shared in [(x, False) for x in loans] + [(x, True) for x in shared_loans or []]:
            rows.append({"category_id": None, "loan_account_id": None if is_shared else ln["loan_account_id"],
                         "loan": True, "name": ln["name"], "kind": "expense",
                         "budget": ln["scheduled"], "typed": 0, "scheduled": ln["scheduled"],
                         "from_schedule": True, "actual": ln["actual"],
                         "shared": ln["actual"] if is_shared else 0, "in_budget": 1})
        # Money in shared accounts that has no budget line here: shown apart, so it can
        # be added (when this file has the category) and isn't silently left out.
        outside = [{"category_id": cid, "name": by_id[cid]["full_name"], "kind": by_id[cid]["kind"],
                    "actual": -v if by_id[cid]["kind"] == "expense" else v}
                   for cid, v in from_shared.items() if cid not in counted and v and by_id[cid]["kind"] != "none"]
        outside += [{"category_id": None, "name": f"{s['parent_name']} : {s['name']}" if s["parent_name"] else s["name"],
                     "kind": s["kind"], "actual": -s["total"] if s["kind"] == "expense" else s["total"]}
                    for s in loose if s["kind"] in ("income", "expense")]
        outside.sort(key=lambda r: (r["kind"] != "income", r["name"].lower()))
        # Finding 81 (Mike's design): this file's spending in categories with no budget line, which
        # the budgeted figures leave out, said apart so it isn't silently missing: by category, then
        # the accounts it was spent from. Nothing is put into the budget by this. Counted as the
        # lines count (loan payments and paystubs are on their own lines, so their parts aren't here).
        skip_groups = {g for ln in loans for g in ln["group_ids"]}
        skip_groups |= {p["group_id"] for p in self.q("SELECT group_id FROM paystubs WHERE date>=? AND date<=?",
                                                      (start.isoformat(), end.isoformat())) if p["group_id"]}
        # Spending with no category is in no budget line either: a group of its own.
        loose_ids = [c["id"] for c in cats if c["kind"] == "expense" and c["id"] not in counted]
        not_in = {}
        extra, args = "", []
        if skip_groups:
            extra, args = f" AND COALESCE(t.group_id,0) NOT IN ({','.join('?' * len(skip_groups))})", list(skip_groups)
        for r in self.q("SELECT t.category_id, t.account_id, a.name AS account_name, SUM(fx(t.amount, t.account_id)) AS s "
                        "FROM transactions t JOIN accounts a ON a.id=t.account_id WHERE t.transfer_id IS NULL "
                        f"AND (t.category_id IN ({','.join('?' * len(loose_ids))}) OR ({self._uncategorized('expense')})) "
                        f"AND t.date>=? AND t.date<=?{extra} GROUP BY 1, 2",
                        loose_ids + [start.isoformat(), end.isoformat()] + args):
            if not r["s"]:
                continue
            cid = r["category_id"]
            g = not_in.setdefault(cid, {"category_id": cid, "name": by_id[cid]["full_name"] if cid else "Uncategorized",
                                        "amount": 0, "accounts": [], **({} if cid else {"uncategorized": True})})
            g["amount"] -= r["s"]
            g["accounts"].append({"account_id": r["account_id"], "name": r["account_name"], "amount": -r["s"]})
        groups = sorted((g for g in not_in.values() if g["amount"]), key=lambda g: (-g["amount"], g["name"].lower()))
        for g in groups:
            g["accounts"].sort(key=lambda a: (-a["amount"], a["name"].lower()))
        not_in_budget = {"amount": sum(g["amount"] for g in groups), "categories": groups}
        inc_b = sum(r["budget"] for r in rows if r["kind"] == "income")
        exp_b = sum(r["budget"] for r in rows if r["kind"] == "expense")
        inc_a = sum(r["actual"] for r in rows if r["kind"] == "income")
        exp_a = sum(r["actual"] for r in rows if r["kind"] == "expense")
        return {"month": m, "rows": rows, "income_budget": inc_b, "expense_budget": exp_b,
                "income_actual": inc_a, "expense_actual": exp_a, "shared_outside": outside,
                "not_in_budget": not_in_budget,
                "includes_shared": shared is not None,
                "days_in_month": end.day,
                "day_of_month": min(today().day, end.day) if today().strftime("%Y-%m") == m
                else (end.day if m < today().strftime("%Y-%m") else 0)}

    # ----- reports ------------------------------------------------------
    # Reports can be limited to some accounts (`account_ids`): used to add an account
    # shared from another environment into this one's reports.
    @staticmethod
    def _acct_filter(account_ids, col="t.account_id"):
        if account_ids is None:
            return "", []
        ids = [int(a) for a in account_ids] or [-1]
        return f" AND {col} IN ({','.join('?' * len(ids))})", ids

    # Money with no category still shows in the reports, as a line of its own (Mike's ruling, 2027-01-01).
    # Its id there; `uncategorized` on a line tells it from a real category somebody named the same.
    UNCATEGORIZED = "none"

    @staticmethod
    def _uncategorized(kind=None):
        """SQL for the entries (t) that count as uncategorized, their sign giving the side. Left out: every
        paystub's lines (it counts at its take-home pay), and what reads as a transfer with no other half
        here: one to another environment or to an account deleted since, an asset's sale or purchase, and a
        payment marked paid with money from outside (no spending is recorded for it)."""
        sign = {"expense": " AND t.amount<0", "income": " AND t.amount>0"}.get(kind, "")
        return ("t.category_id IS NULL AND t.transfer_id IS NULL AND t.xlink_id IS NULL AND t.gone_transfer IS NULL "
                "AND NOT (t.sale_id IS NOT NULL AND (COALESCE(t.part,'')='buy' OR COALESCE(t.part,'') LIKE 'leg:%')) "
                "AND NOT EXISTS(SELECT 1 FROM paystubs ps WHERE ps.group_id=t.group_id) "
                "AND t.id NOT IN (SELECT transaction_id FROM bill_history WHERE by_hand=1 AND transaction_id IS NOT NULL "
                "UNION SELECT escrow_tx_id FROM bill_history WHERE by_hand=1 AND escrow_tx_id IS NOT NULL)" + sign)

    def report_entries(self, start, end, kind="expense", category_id=None, name=None, limit=None):
        """The entries behind one line of "Where the money goes" or "comes from", newest first: a main
        category's, by its id or (matching across environments) its name, or the uncategorized ones
        (category_id UNCATEGORIZED). They add up as the line does: a paystub is one row, its whole
        take-home pay in its net pay category, and never its parts."""
        stubs = []
        if category_id == self.UNCATEGORIZED:
            line, args = self._uncategorized(kind), []
        else:
            line, args = ("COALESCE(p.name, c.name)=? COLLATE NOCASE", [name]) if name else ("COALESCE(p.id, c.id)=?", [int(category_id or 0)])
            line, args = "c.kind=? AND " + line, [kind] + args
            stubs = self.q("SELECT MIN(t.id) AS id, COALESCE(t.seq,0) AS seq, ps.group_id, ps.account_id, ps.date, ps.employer AS payee, "
                           "ps.net AS amount, 1 AS paystub, COALESCE(a.name,'') AS account_name, a.currency, c.id AS category_id, "
                           "c.name AS category_name, c.kind AS category_kind, p.name AS parent_category_name, NULL AS transfer_account_name "
                           "FROM paystubs ps JOIN categories c ON c.id=ps.net_category_id LEFT JOIN categories p ON p.id=c.parent_id "
                           "LEFT JOIN accounts a ON a.id=ps.account_id LEFT JOIN transactions t ON t.group_id=ps.group_id "
                           f"WHERE ps.net<>0 AND {line} AND ps.date>=? AND ps.date<=? GROUP BY ps.group_id", args + [start, end])
            line += " AND NOT EXISTS(SELECT 1 FROM paystubs ps WHERE ps.group_id=t.group_id)"
        rows = self._decorate(self.q(self.TX_SELECT + f"WHERE t.transfer_id IS NULL AND {line} AND t.date>=? AND t.date<=?",
                                     args + [start, end]) + stubs)
        rows.sort(key=lambda r: (r["date"], r["seq"], r["id"] or 0), reverse=True)
        return rows[:limit]

    def spending_by_category(self, start, end, kind="expense", account_ids=None):
        """Totals per main category, as money that entered or left an account: a paystub counts once, at its
        take-home pay, and money with no category has a line of its own."""
        extra, ids = self._acct_filter(account_ids)
        rows = self.q("SELECT COALESCE(p.id, c.id) AS id, COALESCE(p.name, c.name) AS name, "
                      "COALESCE(SUM(fx(t.amount, t.account_id)),0) AS total FROM transactions t JOIN categories c ON c.id=t.category_id "
                      "LEFT JOIN categories p ON p.id=c.parent_id WHERE t.transfer_id IS NULL "
                      "AND c.kind=? AND t.date>=? AND t.date<=?" + extra + " GROUP BY 1,2", [kind, start, end] + ids)
        # Paystubs count at their take-home pay, as in the budget: each category's change goes to the line
        # it's in (a main category's), which the shift alone can be the reason for.
        lines = {r["id"]: r for r in rows}
        cats = {c["id"]: c for c in self.q("SELECT c.id, c.kind, COALESCE(p.id, c.id) AS line, COALESCE(p.name, c.name) AS name "
                                           "FROM categories c LEFT JOIN categories p ON p.id=c.parent_id")}
        for cid, v in self._paystub_shift(start, end, account_ids).items():
            c = cats.get(cid)   # (none: a category deleted since, which the budget leaves out too)
            if c and c["kind"] == kind:
                lines.setdefault(c["line"], {"id": c["line"], "name": c["name"], "total": 0})["total"] += v
        loose = self.q1("SELECT COALESCE(SUM(fx(t.amount, t.account_id)),0) AS s FROM transactions t WHERE "
                        f"{self._uncategorized(kind)} AND t.date>=? AND t.date<=?" + extra, [start, end] + ids)["s"]
        rows = list(lines.values()) + [{"id": self.UNCATEGORIZED, "name": "Uncategorized", "total": loose, "uncategorized": True}]
        for r in rows:
            r["total"] = -r["total"] if kind == "expense" else r["total"]
        rows = [r for r in rows if r["total"] != 0]
        rows.sort(key=lambda r: -r["total"])
        return rows

    # ----- year-end tax report ------------------------------------------------------
    @staticmethod
    def _is_earnings(*names):
        """Money that grew inside an account (interest, dividends, gains), not money put in."""
        ns = [n.lower() for n in names if n]
        return any(n == "investment income" or any(w in n for w in ("interest", "dividend", "capital gain"))
                   for n in ns)

    def tax_report(self, year, account_ids=None):
        """Everything in tax-related categories for one calendar year, with each entry,
        plus what went into and out of Health Savings Accounts (HSA)."""
        try:
            y = int(year)
        except (TypeError, ValueError):
            raise ApiError("Year must be a number, like 2026")
        if not 1900 <= y <= 2200:
            raise ApiError("Year must be a number, like 2026")
        start, end = f"{y}-01-01", f"{y}-12-31"
        extra, ids = self._acct_filter(account_ids)
        rows = self.q("SELECT t.id, t.date, t.number, t.payee, t.memo, t.amount, a.name AS account_name, "
                      "c.name AS cname, c.kind AS kind, p.name AS pname FROM transactions t "
                      "JOIN accounts a ON a.id=t.account_id JOIN categories c ON c.id=t.category_id "
                      "LEFT JOIN categories p ON p.id=c.parent_id WHERE t.transfer_id IS NULL AND c.tax_related=1 "
                      "AND c.kind IN ('income','expense') AND t.date>=? AND t.date<=? AND a.currency=?" + extra +
                      " ORDER BY t.date, t.id", [start, end, self.money_settings()["home"]] + ids)
        # Accounts in other currencies aren't in it (a tax return needs official rates).
        # (a card kept as details only is one of them only when it has entries, from when it was tracked)
        kept = self.details_only_cards()
        others = [{"name": a["name"], "currency": a["currency"]} for a in self.q(
            "SELECT id, name, currency, EXISTS(SELECT 1 FROM transactions WHERE account_id=accounts.id) AS used "
            "FROM accounts WHERE currency!=? AND closed=0 ORDER BY name", (self.money_settings()["home"],))
            if a["used"] or a["id"] not in kept]
        groups = {}
        for r in rows:
            name = f"{r['pname']} : {r['cname']}" if r["pname"] else r["cname"]
            g = groups.setdefault((r["kind"], name), {"name": name, "kind": r["kind"], "total": 0, "items": []})
            amt = r["amount"] if r["kind"] == "income" else -r["amount"]
            g["total"] += amt
            g["items"].append({"id": r["id"], "date": r["date"], "number": r["number"], "payee": r["payee"],
                               "memo": r["memo"], "account_name": r["account_name"], "amount": amt})
        cats = sorted(groups.values(), key=lambda g: g["name"].lower())
        from . import paystubs
        return {"year": y, "other_currencies": others, "income": [g for g in cats if g["kind"] == "income"],
                "expense": [g for g in cats if g["kind"] == "expense"],
                "hsa": self.hsa_report(y, account_ids),
                "pay": paystubs.year_summary(self, y, account_ids),
                # Paychecks with less filled in than usual for their employer this year.
                "paychecks": paystubs.report(self, f"{y}-01-01", f"{y}-12-31",
                                             set(account_ids) if account_ids is not None else None)}

    def hsa_accounts(self):
        return [a for a in self.accounts() if a["details"].get("hsa")]

    def hsa_report(self, y, account_ids=None):
        """For each HSA: contributions (counted for the year they're for), money that grew
        in it, withdrawals, and moves between HSAs (rollovers, neither). Contributions made
        Jan 1 - Apr 15 of the next year are listed so they can be counted for this one."""
        all_hsa = {a["id"]: a for a in self.hsa_accounts()}
        accts = [a for a in all_hsa.values() if account_ids is None or a["id"] in account_ids]
        out = []
        for a in accts:
            rows = self.q("SELECT t.id, t.date, t.payee, t.memo, t.amount, t.tax_year, c.name AS cname, "
                          "p.name AS pname, o.account_id AS other_id, oa.name AS other_name, oa.type AS other_type, "
                          "(o.group_id IS NOT NULL AND EXISTS(SELECT 1 FROM paystubs ps WHERE ps.group_id=o.group_id)) "
                          "AS payroll "
                          "FROM transactions t LEFT JOIN categories c ON c.id=t.category_id "
                          "LEFT JOIN categories p ON p.id=c.parent_id LEFT JOIN transactions o ON o.id=t.transfer_id "
                          "LEFT JOIN accounts oa ON oa.id=o.account_id "
                          "WHERE t.account_id=? AND t.date>=? AND t.date<=? ORDER BY t.date, t.id",
                          (a["id"], f"{y}-01-01", f"{y + 1}-04-15"))
            acc = {"id": a["id"], "name": a["name"], "source": a["details"].get("hsa_source") or "personal",
                   "contributions": [], "next_year": [], "earnings": 0, "withdrawals": [], "between": 0}
            for r in rows:
                yr = int(r["date"][:4])
                item = {"id": r["id"], "date": r["date"], "amount": abs(r["amount"]),
                        "from": r["other_name"] or r["payee"], "memo": r["memo"]}
                if r["other_id"] in all_hsa:
                    if yr == y:
                        acc["between"] += r["amount"]
                elif r["amount"] > 0 and self._is_earnings(r["cname"], r["pname"]):
                    if yr == y:
                        acc["earnings"] += r["amount"]
                elif r["amount"] > 0:
                    counts = r["tax_year"] or yr
                    # Before tax: the account's money comes from the employer, or this came
                    # out of a paycheck (a paystub line): on the W-2, not deducted.
                    item["pretax"] = acc["source"] == "employer" or bool(r["payroll"])
                    if r["payroll"]:
                        item["from"] = f"{item['from']} (payroll)"
                    # Made Jan 1 - Apr 15: may count for the year before (the IRS allows it for
                    # your own contributions; employer money counts for the W-2 year).
                    item["may_move"] = r["date"][5:] <= "04-15" and not item["pretax"]
                    item["counts_for"] = counts
                    if counts == y:
                        acc["contributions"].append(item)
                    elif yr == y + 1 and item["may_move"]:
                        acc["next_year"].append(item)
                elif yr == y:
                    item["to"] = item.pop("from")
                    item["to_card"] = r["other_type"] in self.CARD_TYPES
                    item["to_id"] = r["other_id"]
                    acc["withdrawals"].append(item)
            acc["contributed"] = sum(i["amount"] for i in acc["contributions"])
            acc["pretax"] = sum(i["amount"] for i in acc["contributions"] if i["pretax"])
            acc["after_tax"] = acc["contributed"] - acc["pretax"]
            acc["withdrawn"] = sum(i["amount"] for i in acc["withdrawals"])
            # Paid to a card from the HSA vs what that card charged this year: a gap means a
            # statement or a payment is missing (or the card isn't only for HSA spending).
            cards = {}
            for w in acc["withdrawals"]:
                if w["to_card"] and w["to_id"]:
                    cards.setdefault(w["to_id"], {"name": w["to"], "paid": 0})["paid"] += w["amount"]
            for cid, c in cards.items():
                c["charged"] = -self.q1("SELECT COALESCE(SUM(amount),0) s FROM transactions WHERE account_id=? "
                                        "AND amount<0 AND transfer_id IS NULL AND date>=? AND date<=?",
                                        (cid, f"{y}-01-01", f"{y}-12-31"))["s"]
            acc["cards"] = list(cards.values())
            out.append(acc)
        return out

    def hsa_limit(self, y):
        return (self.get_setting("hsa_limits", {}) or {}).get(str(int(y)))

    def set_hsa_limit(self, year, amount):
        try:
            y = int(year)
        except (TypeError, ValueError):
            raise ApiError("Year must be a number, like 2026")
        limits = dict(self.get_setting("hsa_limits", {}) or {})
        if amount in (None, ""):
            limits.pop(str(y), None)
        else:
            cents = typed_amount(amount, f"IRS limit for {year}", "+", "An HSA limit can't be negative.")
            limits[str(y)] = cents
        self.set_setting("hsa_limits", limits)
        self.changed()
        return limits.get(str(y))

    def set_tax_year(self, tid, year):
        """Count an HSA contribution made Jan 1 - Apr 15 for the year before (or not)."""
        r = self.q1("SELECT t.date, t.amount, a.details FROM transactions t JOIN accounts a ON a.id=t.account_id "
                    "WHERE t.id=?", (tid,))
        if not r:
            raise ApiError("No such transaction", 404)
        det = json.loads(r["details"] or "{}")
        if not det.get("hsa") or r["amount"] <= 0:
            raise ApiError("Only money put into an HSA can count for another year")
        made = int(r["date"][:4])
        y = int(year) if year not in (None, "") else made
        payroll = self.q1("SELECT 1 FROM transactions t JOIN transactions o ON o.id=t.transfer_id "
                          "JOIN paystubs ps ON ps.group_id=o.group_id WHERE t.id=?", (tid,))
        if (det.get("hsa_source") == "employer" or payroll) and y != made:
            raise ApiError("Employer contributions count for the year they were made (as on your W-2)")
        if y not in (made, made - 1) or (y == made - 1 and r["date"][5:] > "04-15"):
            raise ApiError(f"A contribution made on {r['date']} can only count for {made}"
                           + (f" or {made - 1}" if r["date"][5:] <= "04-15" else ""))
        with self.lock:
            self.db.execute("UPDATE transactions SET tax_year=? WHERE id=?", (None if y == made else y, tid))
            self._commit()
            self.changed()
        return y

    def income_vs_spending(self, months=12, account_ids=None):
        first = add_months(today().replace(day=1), -(months - 1), 1)
        extra, ids = self._acct_filter(account_ids)
        rows = self.q("SELECT substr(t.date,1,7) AS month, c.kind AS kind, COALESCE(SUM(fx(t.amount, t.account_id)),0) AS total "
                      "FROM transactions t JOIN categories c ON c.id=t.category_id "
                      "WHERE t.transfer_id IS NULL AND c.kind IN ('income','expense') AND t.date>=?" + extra +
                      " GROUP BY 1,2", [first.isoformat()] + ids)
        # Uncategorized money counts too, on the side its sign gives.
        rows += self.q("SELECT substr(t.date,1,7) AS month, CASE WHEN t.amount<0 THEN 'expense' ELSE 'income' END AS kind, "
                       "COALESCE(SUM(fx(t.amount, t.account_id)),0) AS total FROM transactions t "
                       f"WHERE {self._uncategorized()} AND t.date>=?" + extra + " GROUP BY 1,2", [first.isoformat()] + ids)
        kinds = {c["id"]: c["kind"] for c in self.q("SELECT id, kind FROM categories")}
        out = []
        for i in range(months):
            m, start, end = self.month_range(add_months(first, i, 1).strftime("%Y-%m"))
            shift = {"income": 0, "expense": 0}   # (paystubs count at their take-home pay)
            for cid, v in self._paystub_shift(start.isoformat(), end.isoformat(), account_ids).items():
                if kinds.get(cid) in shift:
                    shift[kinds[cid]] += v
            inc = sum(r["total"] for r in rows if r["month"] == m and r["kind"] == "income") + shift["income"]
            exp = -sum(r["total"] for r in rows if r["month"] == m and r["kind"] == "expense") - shift["expense"]
            out.append({"month": m, "income": inc, "spending": exp, "net": inc - exp})
        return out

    @staticmethod
    def was_details_only(details, day):
        """Whether a card was kept as details only at the end of a day (its periods, each from the day it
        was made so up to the day it was tracked again)."""
        return any(p["from"] <= day and (not p.get("to") or p["to"] > day) for p in details.get("details_only_periods") or [])

    def net_worth_history(self, months=12, account_ids=None):
        """Net worth at the end of each month (today for this one). A card counts in the months it was
        tracked at the end of, and not in those it was kept as details only (Mike's ruling, 2026-12-29)."""
        extra_a, ids_a = self._acct_filter(account_ids, "id")
        extra_t, ids_t = self._acct_filter(account_ids, "account_id")
        accs = self.q("SELECT id, opening_balance, opening_date, currency, details, fx(opening_balance, id) AS opening_home "
                      "FROM accounts WHERE 1=1" + extra_a, ids_a)
        snap = self._snapshot_accounts() & {a["id"] for a in accs}
        spans = {a["id"]: json.loads(a["details"]) for a in accs if "details_only_periods" in (a["details"] or "")}
        out = []
        first = today().replace(day=1)
        for i in range(months - 1, -1, -1):
            mstart = add_months(first, -i, 1)
            mend = add_months(mstart, 1, 1) - dt.timedelta(days=1)
            if mend > today():
                mend = today()
            # Other currencies at their rough rate; left out without one. A value account (snapshots)
            # counts at its value in effect that day, read from its snapshots.
            left = snap | {i for i, d in spans.items() if self.was_details_only(d, mend.isoformat())}
            total = sum(a["opening_home"] or 0 for a in accs if a["opening_date"] <= mend.isoformat() and a["id"] not in left)
            total += self.q1("SELECT COALESCE(SUM(fx(amount, account_id)),0) s FROM transactions WHERE date<=?" + extra_t +
                             (f" AND account_id NOT IN ({','.join('?' * len(left))})" if left else ""),
                             [mend.isoformat()] + ids_t + sorted(left))["s"]
            for a in accs:
                if a["id"] in snap:
                    total += self.to_home(self.balance_walk(a["id"], mend.isoformat(), opening=a), a["currency"]) or 0
            out.append({"month": mstart.strftime("%Y-%m"), "net_worth": total})
        return out

    def totals(self, accs):
        """What these accounts hold, per currency, and all together in the main currency
        (other currencies at their rough rate, marked approximate; left out without one)."""
        ms = self.money_settings()
        per, assets, debts, left_out, approx = {}, 0, 0, set(), False
        for a in accs:
            if a.get("details_only"):
                continue
            code = a.get("currency") or ms["home"]
            p = per.setdefault(code, {"currency": code, "assets": 0, "debts": 0, "net_worth": 0, "accounts": 0})
            p["debts" if a["liability"] else "assets"] += a["balance"]
            p["net_worth"] += a["balance"]
            p["accounts"] += 1
            h = self.to_home(a["balance"], code)
            if h is None:
                left_out.add(code)
                continue
            approx = approx or code != ms["home"]
            if a["liability"]:
                debts += h
            else:
                assets += h
        order = sorted(per.values(), key=lambda p: (p["currency"] != ms["home"], p["currency"]))
        return {"home": ms["home"], "rates": ms["rates"], "currencies": order, "assets": assets, "debts": debts,
                "net_worth": assets + debts, "approximate": approx, "left_out": sorted(left_out)}

    def summary(self, due_days=14, recent=8):
        accs = [a for a in self.accounts(include_closed=False) if not a["details_only"]]
        t = today()
        mstart = t.replace(day=1).isoformat()
        # Net worth now (Mike's ruling): each account as of today, as Reports' net worth has it.
        tot = self.totals([dict(a, balance=a["balance_today"]) for a in accs])
        return {
            "today": t.isoformat(),
            "accounts": accs,
            "assets": tot["assets"], "debts": tot["debts"], "net_worth": tot["net_worth"], "money": tot,
            "upcoming": [u for u in self.upcoming(max(1, min(90, due_days))) if not u.get("split_of")],
            "spending": self.spending_by_category(mstart, t.isoformat()),
            "budget": self.budget(),
            "recent": self.recent_entries(recent),
            "backup": self.backup_status(),
        }

    def recent_entries(self, n=8):
        """The latest entries as people think of them: one line per transaction. A paycheck
        with its paystub or a split payment is one line (its total); a transfer between two
        accounts here is one line (the side the money leaves)."""
        kept = self.details_only_cards()
        rows = [t for t in self.transactions(limit=max(40, n * 8) if not kept else 10 ** 9) if t["account_id"] not in kept][:max(40, n * 8)]
        out, groups, seen_tx = [], {}, set()
        for t in rows:
            if t.get("checkpoint"):   # (a balance checkpoint isn't a transaction)
                continue
            g = t.get("group_id")
            if g:
                if g in groups:
                    first = groups[g]
                    first["amount"] += t["amount"]
                    first["paystub"] = first.get("paystub") or t.get("paystub")
                    continue
                groups[g] = t = dict(t)
                out.append(t)
                continue
            other = t.get("transfer_id")
            if other and (other in seen_tx or t["id"] in seen_tx):
                continue
            if other:
                seen_tx.update((t["id"], other))
                # (the other side of a split payment's part, like a loan's principal: the
                # payment's own line already stands for it)
                o = self.q1("SELECT group_id FROM transactions WHERE id=?", (other,))
                if o and o["group_id"]:
                    continue
                if t["amount"] > 0:   # show the leg the money leaves, when it's here
                    leg = next((x for x in rows if x["id"] == other), None)
                    if leg:
                        t = leg
            out.append(t)
        for t in groups.values():
            t["category_label"] = "Paystub" if t.get("paystub") else "Split"
        return out[:n]

    # ----- Tools: the Promotional Balances Tracker (Package F part 1) ------------------------------
    # Mike's design. A notebook page that does arithmetic, not a second ledger: each promotion is
    # typed (a name, its current balance, its end date), kept current by hand like an asset's value,
    # grouped in sections (a typed name, or a card here). It links to nothing, with one exception: a
    # section pointing at a card READS that card's most recently entered statement balance. It models
    # no interest and writes nothing to any account, register or schedule.

    @staticmethod
    def promo_math(balance, end_date, on=None):
        """Mike's settled payoff method: months remaining = floor(days remaining / 30) (days: the end
        date minus today); monthly payment = current balance / months remaining, rounded up to the
        cent (so it's never below the share). The floor pays the balance off about a month early (350
        days: 11 months, not 11.7); there's no other buffer. Worked out from the current typed balance
        whenever shown, never stored, so a missed month raises it. Under 30 days left (or the end date
        past): the whole balance, urgent. (A zero balance never exists: saving zero removes the
        promotion, once confirmed.)"""
        t = on or today()
        days = (dt.date.fromisoformat(end_date) - t).days
        months = max(0, days // 30)
        if balance <= 0:
            return {"days": days, "months": months, "payment": 0, "urgent": False}
        if months == 0:
            return {"days": days, "months": 0, "payment": balance, "urgent": True}
        return {"days": days, "months": months, "payment": -(-balance // months), "urgent": False}

    def promotions(self, on=None):
        """The tracker's page: its sections (each with its promotions, their payments worked out now,
        the section's promo total, and, for a section pointing at a card with an entered statement,
        the likely non-promo amount and the suggested payment), and the grand total at the top. A
        section's figures are in its card's currency (a typed section: the main currency); the grand
        total follows the app's convention across currencies (rough rates, marked approximate; left
        out without one)."""
        t = on or today()
        ms = self.money_settings()
        accts = {a["id"]: a for a in self.q("SELECT id, name, type, currency, details FROM accounts")}
        out, grand, approx, left_out = [], 0, False, set()
        kept = self.details_only_cards()
        for s in self.q("SELECT * FROM promo_sections ORDER BY seq, id"):
            card = accts.get(s["account_id"]) if s["account_id"] else None
            cur = card["currency"] if card else ms["home"]
            promos = []
            # (earliest end date first; the same end date keeps the order they were added in)
            for p in self.q("SELECT * FROM promos WHERE section_id=? ORDER BY end_date, id", (s["id"],)):
                promos.append(dict(p, **self.promo_math(p["balance"], p["end_date"], t)))
            if not promos:
                continue   # (a section is its promotions: none, no section)
            total = sum(p["payment"] for p in promos)
            sec = {"id": s["id"], "name": card["name"] if card else s["name"], "account_id": card["id"] if card else None,
                   "currency": cur, "promos": promos, "promo_total": total,
                   "promo_balance": sum(p["balance"] for p in promos)}
            # The one link back: a pointed card's most recently entered statement balance, read only.
            if card and card["type"] in self.CARD_TYPES:
                try:
                    last = (json.loads(card["details"] or "{}") or {}).get("last_statement") or {}
                except ValueError:
                    last = {}
                if last.get("date") and last.get("balance") is not None:
                    sec.update(statement_date=last["date"], statement_balance=last["balance"])
                    try:
                        age = (t - dt.date.fromisoformat(str(last["date"])[:10])).days
                    except ValueError:
                        age = None
                    # Finding 62: a statement more than 30 days old is spent (its due date has passed; a
                    # newer one exists or is about to): it's shown, said to be old, and nothing is worked
                    # out from it. A fresh one: the non-promo part never goes below zero, so the suggested
                    # payment is never less than the promotions' own payments (a note says when the
                    # promotions add up to more than the statement balance).
                    if age is None or age > 30:
                        sec["statement_stale"] = True
                    else:
                        likely = max(0, last["balance"] - sec["promo_balance"])
                        sec.update(likely_non_promo=likely, suggested_payment=total + likely,
                                   promos_exceed_statement=sec["promo_balance"] > last["balance"])
            h = self.to_home(total, cur)
            if h is None:
                left_out.add(cur)
            else:
                grand += h
                approx = approx or cur != ms["home"]
            out.append(sec)
        return {"today": t.isoformat(), "home": ms["home"], "sections": out, "grand_total": grand,
                "approximate": approx, "left_out": sorted(left_out),
                "cards": [{"id": a["id"], "name": a["name"], "currency": a["currency"]}
                          for a in sorted(accts.values(), key=lambda a: a["name"].lower())
                          if a["type"] in self.CARD_TYPES and a["id"] not in kept]}

    def _promo_section_for(self, data):
        """The section a promotion goes in: an existing one (section_id), a card here (account_id: its
        section, made the first time), or a new typed name (section_name)."""
        if data.get("account_id"):
            aid = int(data["account_id"])
            a = self.q1("SELECT id, name, type FROM accounts WHERE id=?", (aid,))
            if not a or a["type"] not in self.CARD_TYPES:
                raise ApiError("Choose a credit card or line of credit here", field="section")
            self.refuse_details_only([aid], "section")
            s = self.q1("SELECT id FROM promo_sections WHERE account_id=?", (aid,))
            if s:
                return s["id"]
            return self._new_promo_section(a["name"], aid)
        if str(data.get("section_name") or "").strip():
            name = self._promo_name(data["section_name"], "section_name", "the account")
            same = self.q1("SELECT id FROM promo_sections WHERE account_id IS NULL AND name=? COLLATE NOCASE", (name,))
            return same["id"] if same else self._new_promo_section(name, None)   # (a name already there: that section)
        sid = int(data.get("section_id") or 0)
        if not sid or not self.q1("SELECT 1 FROM promo_sections WHERE id=?", (sid,)):
            raise ApiError("Choose the account it's on", field="section")
        return sid

    @staticmethod
    def _promo_name(v, field, what):
        n = str(v or "").strip()[:120]
        if not n:
            raise ApiError(f"Enter {what}'s name", field=field)
        return n

    def _new_promo_section(self, name, account_id):
        seq = self.q1("SELECT COALESCE(MAX(seq),0) m FROM promo_sections")["m"] + 10
        return self.db.execute("INSERT INTO promo_sections(name,account_id,seq) VALUES(?,?,?)",
                               (name, account_id, seq)).lastrowid

    # Sections come from their promotions (Package F part 1 refinement): a section is just the
    # promotions grouped under one card or name. There's no adding or deleting one on its own: it
    # appears with its first promotion and goes with its last.
    def rename_promo_section(self, sid, name):
        """Rename a typed section (a card's section takes the card's name)."""
        with self.lock:
            s = self.q1("SELECT * FROM promo_sections WHERE id=?", (int(sid),))
            if not s:
                raise ApiError("No such section", 404)
            if s["account_id"] and self.q1("SELECT 1 FROM accounts WHERE id=?", (s["account_id"],)):
                raise ApiError("This section is the card's: it takes the card's name")
            self.db.execute("UPDATE promo_sections SET name=? WHERE id=?",
                            (self._promo_name(name, "name", "the account"), s["id"]))
            self._commit()
            self.changed()
        return int(sid)

    def _prune_promo_sections(self):
        """A section with no promotion left isn't there any more."""
        self.db.execute("DELETE FROM promo_sections WHERE id NOT IN (SELECT section_id FROM promos)")

    def save_promo(self, data, pid=None, balance_date=None):
        """Create or change a promotion: its name, current balance (a value, never signed), end date
        and section (see _promo_section_for). Saving a balance moves its date to today, even the same
        balance (it records that it was checked); changing anything else doesn't. A promotion never
        has a zero balance: creating one at zero is refused, and saving zero removes it, but only
        with `remove` (the screens ask first; without it nothing changes). Returns its id."""
        old = self.q1("SELECT * FROM promos WHERE id=?", (int(pid),)) if pid else None
        if pid and not old:
            raise ApiError("No such promotion", 404)
        name = self._promo_name(data.get("name", old and old["name"]), "name", "the promotion") if (not old or "name" in data) \
            else old["name"]
        if "balance" in data or not old:
            if str(data.get("balance") if data.get("balance") is not None else "").strip() == "":
                raise ApiError("Enter the current balance", field="balance")
            with about("balance"):
                bal = typed_amount(data.get("balance"), "Balance", "+", "A promotion's balance can't be negative.")
        else:
            bal = old["balance"]
        if bal == 0:
            if not old:
                raise ApiError("A promotion needs a non-zero balance", field="balance")
            if not data.get("remove"):
                raise ApiError(f"{old['name']}'s balance is zero: saving it removes the promotion (confirm to remove it)",
                               409, field="balance")
            self.delete_promo(old["id"])
            return int(pid)
        if "end_date" in data or not old:
            if not str(data.get("end_date") or "").strip():
                raise ApiError("Enter the date the promotion ends", field="end_date")
            with about("end_date"):
                end = parse_date(data.get("end_date"), "End date").isoformat()
            # Finding 80: an end date that has passed is refused (a new promotion, or a date being changed;
            # a promotion carried over from another environment comes as it was: balance_date).
            if end < today().isoformat() and not balance_date:
                raise ApiError("That end date has passed: enter the date the promotion ends, today or later", field="end_date")
        else:
            end = old["end_date"]
        # More than 12 months left (the settled count, days / 30 rounded down) is saved only once confirmed:
        # the tracker is for the usual short promotions, and a far-off date is most often a typing slip.
        # Asked when the end date is entered or changed, never for a save that leaves it (audit card 29).
        months = self.promo_math(bal, end)["months"]
        if months > 12 and (not old or end != old["end_date"]) and not data.get("confirmed") and not balance_date:
            raise ApiError(f"This promotion has {months} months left, ending {end}. Confirm to save it.", 409, field="end_date")
        with self.lock:
            moving = not old or any(data.get(k) not in (None, "") for k in ("section_id", "account_id", "section_name"))
            sid = self._promo_section_for(data) if moving else old["section_id"]
            bdate = today().isoformat() if (not old or "balance" in data) else old["balance_date"]
            if balance_date and not old:   # (a promotion moved here from another environment keeps its date)
                bdate = parse_date(balance_date, "Balance date").isoformat()
            if old:
                self.db.execute("UPDATE promos SET section_id=?, name=?, balance=?, balance_date=?, end_date=? WHERE id=?",
                                (sid, name, bal, bdate, end, old["id"]))
            else:
                pid = self.db.execute("INSERT INTO promos(section_id,name,balance,balance_date,end_date) VALUES(?,?,?,?,?)",
                                      (sid, name, bal, bdate, end)).lastrowid
            self._prune_promo_sections()   # (moved out of its section's last place: that section goes)
            self._commit()
            self.changed()
        return int(pid)

    def promo_exists(self, pid):
        return bool(self.q1("SELECT 1 FROM promos WHERE id=?", (int(pid),)))

    def _drop_promo_pointers(self, aids):
        """A card that's gone (deleted, moved to another environment): its tracker section keeps its
        promotions under the card's last name, pointing at nothing."""
        for aid in aids:
            self.db.execute("UPDATE promo_sections SET name=COALESCE((SELECT name FROM accounts WHERE id=?), name), "
                            "account_id=NULL WHERE account_id=?", (aid, aid))

    def delete_promo(self, pid):
        with self.lock:
            if not self.db.execute("DELETE FROM promos WHERE id=?", (int(pid),)).rowcount:
                raise ApiError("No such promotion", 404)
            self._prune_promo_sections()   # (its section's last one: the section goes with it)
            self._commit()
            self.changed()

    def backup_status(self):
        last = self.q1("SELECT * FROM backup_log WHERE ok=1 ORDER BY id DESC LIMIT 1")
        failed = self.q1("SELECT * FROM backup_log ORDER BY id DESC LIMIT 1")
        return {"last_ok": last, "last": failed, "pending_changes": self.dirty_since is not None}

    def log_backup(self, kind, destination, name, ok, message=""):
        with self.lock:
            self.db.execute("INSERT INTO backup_log(at,kind,destination,name,ok,message) VALUES(?,?,?,?,?,?)",
                            (utc_stamp(), kind, destination, name, int(ok), message[:500]))
            self.db.execute("DELETE FROM backup_log WHERE id NOT IN (SELECT id FROM backup_log "
                            "ORDER BY id DESC LIMIT 200)")
            self._commit()

    def backup_log(self, n=30):
        return self.q("SELECT * FROM backup_log ORDER BY id DESC LIMIT ?", (n,))


# ----- the change history for accounts, scheduled items, categories and budgets ------------
# (Entries record their own changes in save_transaction / delete_transaction.)
def _logged_save(fn, kind, table):
    def save(self, data, xid=None, *a, **k):
        before = self._snap(table, xid) if xid else None
        rid = fn(self, data, xid, *a, **k)
        self._log_row(kind, rid or xid, before, self._snap(table, rid or xid))
        return rid
    save.__doc__ = fn.__doc__
    return save


def _logged_delete(fn, kind, table, extra=None):
    def delete(self, xid, *a, **k):
        before = self._snap(table, xid)
        note = extra(self, before) if extra and before else ""
        out = fn(self, xid, *a, **k)
        self._log_row(kind, xid, before, None, note)
        return out
    delete.__doc__ = fn.__doc__
    return delete


def _logged_skip(fn):
    def skip(self, bid):
        before = self._snap("bills", bid)
        out = fn(self, bid)
        after = self._snap("bills", bid)
        self._log_row("bill", bid, before, after,
                      f"Skipped a date: {self._describe('bill', before)} (next {after['next_date'] if after else '?'})")
        return out
    return skip


def _logged_budget(fn):
    def set_budget(self, items):
        names = {c["id"]: c["full_name"] for c in self.categories()}
        state = lambda: ({r["category_id"]: r["amount"] for r in self.q("SELECT * FROM budget")},
                         {c["id"]: c["in_budget"] for c in self.categories()})
        before = state()
        out = fn(self, items)
        after = state()
        lines = []
        for cid in sorted(set(before[0]) | set(after[0]) | {c for c in after[1] if after[1][c] != before[1].get(c)},
                          key=lambda c: names.get(c, "")):
            b, a = before[0].get(cid, 0), after[0].get(cid, 0)
            if b != a:
                lines.append(f"{names.get(cid, '?')} {b / 100:,.2f} → {a / 100:,.2f}")
            elif after[1].get(cid) != before[1].get(cid):
                lines.append(f"{names.get(cid, '?')} {'added to' if after[1].get(cid) else 'taken out of'} the budget")
        if lines and self.audit:
            try:
                self.audit("budget", None, "change", {"amounts": {str(k): v for k, v in before[0].items()}},
                           {"amounts": {str(k): v for k, v in after[0].items()}}, "Budget: " + "; ".join(lines))
            except Exception:
                pass
        return out
    return set_budget


Store.save_account = _logged_save(Store.save_account, "account", "accounts")
Store.delete_account = _logged_delete(
    Store.delete_account, "account", "accounts",
    lambda self, r: f"Deleted account: {r['name']} ({r['type']}) with its "
                    f"{self.q1('SELECT COUNT(*) n FROM transactions WHERE account_id=?', (r['id'],))['n']} entries")
Store.save_bill = _logged_save(Store.save_bill, "bill", "bills")
Store.delete_bill = _logged_delete(Store.delete_bill, "bill", "bills")
Store.skip_bill = _logged_skip(Store.skip_bill)
Store.save_category = _logged_save(Store.save_category, "category", "categories")
Store.delete_category = _logged_delete(Store.delete_category, "category", "categories")
Store.set_budget = _logged_budget(Store.set_budget)
