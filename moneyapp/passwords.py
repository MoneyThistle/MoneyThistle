"""The password policy (finding 87, Mike's ruling): one check for every new password, whether a
person is created or a password is changed or reset.

  1. At least 12 characters (an administrator may set another minimum, never below 8).
  2. Not a common password: the candidate (trimmed, any case) must not be in the bundled list,
     common_passwords.txt, beside this file.
  3. Always on, and no setting turns them off (security package, card 18), all ignoring case:
     - no run of 4 or more neighbouring keys in one row of a keyboard, either direction (the
       letter rows and the number row of QWERTY, Dvorak, Colemak, AZERTY and QWERTZ), anywhere
       in the password;
     - no character 3 or more times in a row;
     - no 4 or more letters or digits stepping up or down by one (abcd, wxyz, 1234, 9876; no
       wrapping round from z to a or 9 to 0).
  4. Composition rules (a symbol, a number, a capital letter, a lowercase letter) only when an
     administrator turns them on; all are off at first.

A refusal names the rule that was broken and never repeats the password or the part of it that
broke the rule.

The list ships with the app and is read from disk once, into memory; nothing here ever uses the
network (MoneyThistle must work on offline and air-gapped installs). Passwords already set are
never checked again: the policy applies when a password is set, never at sign-in.

The list file is a provenance header (lines "# key: value"), a blank line, then one entry per
line, normalised (trimmed, lower case, no duplicates or blank lines, sorted). The header says
where the list came from and how old it is; its `entries` and `sha256` describe the lines after
the blank line. tools/blocklist.py refreshes it and checks it against the source at release time.
"""
import hashlib
import os
import secrets
import threading

from .store import ApiError

MIN_LENGTH = 12        # the minimum until an administrator sets another
MIN_FLOOR = 8          # the lowest minimum an administrator may set
MIN_CEILING = 128      # (and the highest)
LIST_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "common_passwords.txt")
TOO_SHORT = "Passwords need at least 12 characters"
TOO_SHORT_N = "Passwords need at least {} characters"
TOO_COMMON = "That password is too common; choose another."
KEYBOARD = "That password has 4 or more keys in a row on a keyboard (like qwer or asdf); choose another."
REPEATS = "That password has the same character 3 or more times in a row; choose another."
SEQUENCE = "That password has 4 or more letters or numbers in order (like abcd or 1234); choose another."
NEEDS = {"symbol": "Passwords here need a symbol (like ! or #)",
         "number": "Passwords here need a number",
         "upper": "Passwords here need a capital letter",
         "lower": "Passwords here need a lowercase letter"}
# The options an administrator can change, and what they are until then.
DEFAULT_RULES = {"min_length": MIN_LENGTH, "symbol": False, "number": False, "upper": False, "lower": False}

# Each layout's number row and letter rows, without Shift, in lower case.
KEYBOARD_ROWS = {
    "qwerty": ("`1234567890-=", "qwertyuiop[]\\", "asdfghjkl;'", "zxcvbnm,./"),
    "dvorak": ("`1234567890[]", "',.pyfgcrl/=\\", "aoeuidhtns-", ";qjkxbmwvz"),
    "colemak": ("`1234567890-=", "qwfpgjluy;[]\\", "arstdhneio'", "zxcvbkm,./"),
    "azerty": ("\u00b2&\u00e9\"'(-\u00e8_\u00e7\u00e0)=", "1234567890\u00b0+", "azertyuiop^$",
               "qsdfghjklm\u00f9*", "<wxcvbn,;:!"),
    "qwertz": ("^1234567890\u00df\u00b4", "qwertzuiop\u00fc+", "asdfghjkl\u00f6\u00e4#", "<yxcvbnm,.-"),
}
RUN = 4                # keys in a row, or letters or digits in order, that count as a run
REPEAT = 3             # the same character this many times in a row


def _runs():
    """Every 4 neighbouring keys of every row of every layout, both ways round."""
    out = set()
    for rows in KEYBOARD_ROWS.values():
        for row in rows:
            for s in (row, row[::-1]):
                out.update(s[i:i + RUN] for i in range(len(s) - RUN + 1))
    return frozenset(out)


KEY_RUNS = _runs()


def has_keyboard_run(password):
    p = password.lower()
    return any(p[i:i + RUN] in KEY_RUNS for i in range(len(p) - RUN + 1))


def has_repeat(password):
    p = password.lower()
    return any(len(set(p[i:i + REPEAT])) == 1 for i in range(len(p) - REPEAT + 1))


def has_sequence(password):
    """4 or more letters (a-z) or digits each one up, or each one down, from the last."""
    p = password.lower()
    for i in range(len(p) - RUN + 1):
        s = p[i:i + RUN]
        if not (all("a" <= c <= "z" for c in s) or all("0" <= c <= "9" for c in s)):
            continue
        steps = {ord(b) - ord(a) for a, b in zip(s, s[1:])}
        if steps in ({1}, {-1}):
            return True
    return False


def clean_rules(rules):
    """An administrator's options, checked: the minimum a whole number from 8 to 128, the
    composition rules on or off. Anything missing keeps its default."""
    out = dict(DEFAULT_RULES)
    rules = rules or {}
    if "min_length" in rules:
        try:
            n = int(str(rules["min_length"]).strip())
        except (TypeError, ValueError):
            n = None
        if n is None or not MIN_FLOOR <= n <= MIN_CEILING:
            raise ApiError(f"The minimum length is a number from {MIN_FLOOR} to {MIN_CEILING}", field="min_length")
        out["min_length"] = n
    for k in NEEDS:
        if k in rules:
            out[k] = rules[k] in (True, 1, "1", "true", "on")
    return out

_lock = threading.Lock()
_common = None


def normalise(lines):
    """A list as it's kept and compared: each entry trimmed and in lower case, no blank lines or
    duplicates, sorted (so two copies of one list always compare equal)."""
    return sorted({line.strip().lower() for line in lines if line.strip()})


def entries_hash(entries):
    """The SHA-256 of the entries as the file holds them (one per line, each line ending in \\n)."""
    return hashlib.sha256("".join(e + "\n" for e in entries).encode("utf-8")).hexdigest()


def read_list(path=LIST_FILE):
    """(header, entries) of a list file: the header's "key: value" pairs, and the entries."""
    with open(path, encoding="utf-8", newline="") as f:
        text = f.read().replace("\r\n", "\n")
    head, _sep, body = text.partition("\n\n")
    header = {}
    for line in head.split("\n"):
        if line.startswith("# ") and ": " in line:
            k, v = line[2:].split(": ", 1)
            header[k.strip()] = v.strip()
    entries = body.split("\n")
    if entries and entries[-1] == "":
        entries.pop()
    return header, entries


def write_list(path, header, entries):
    """Write a list file: the header (keys in the order given) with the entry count and hash
    filled in, a blank line, then the entries."""
    header = dict(header, entries=str(len(entries)), sha256=entries_hash(entries))
    lines = ["# MoneyThistle common-password list (finding 87). Bundled with the app, read locally only."]
    lines += [f"# {k}: {v}" for k, v in header.items()]
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write("\n".join(lines) + "\n\n" + "".join(e + "\n" for e in entries))


def _load():
    global _common
    with _lock:
        if _common is None:
            try:
                _header, entries = read_list()
            except OSError:
                # (fail closed: without its list this install can't tell a common password)
                raise ApiError("The list of common passwords is missing from this installation; "
                               "reinstall MoneyThistle to set a password.", 500)
            _common = frozenset(entries)
    return _common


def is_common(password):
    """Whether a password is on the bundled list (trimmed, any case)."""
    return (password or "").strip().lower() in _load()


def check_new_password(password, rules=None):
    """The one check every new password goes through (creating a person, changing or resetting a
    password), with this installation's options (rules; the defaults when None). Raises ApiError
    naming the rule that was broken; returns None when the password may be used."""
    rules = dict(DEFAULT_RULES, **(rules or {}))
    n = max(MIN_FLOOR, int(rules["min_length"]))
    if not isinstance(password, str) or len(password) < n:
        raise ApiError(TOO_SHORT if n == MIN_LENGTH else TOO_SHORT_N.format(n), field="password")
    if is_common(password):
        raise ApiError(TOO_COMMON, field="password")
    if has_keyboard_run(password):
        raise ApiError(KEYBOARD, field="password")
    if has_repeat(password):
        raise ApiError(REPEATS, field="password")
    if has_sequence(password):
        raise ApiError(SEQUENCE, field="password")
    for k, ok in (("symbol", lambda c: not c.isalnum()), ("number", str.isdigit),
                  ("upper", str.isupper), ("lower", str.islower)):
        if rules.get(k) and not any(ok(c) for c in password):
            raise ApiError(NEEDS[k], field="password")


def placeholder_password(rules):
    """A random starting password for someone who will choose their own from a link: never shown,
    sent or logged. It goes through the same check as any other, with this installation's options
    (rules), and about 3 in 100 random ones break a rule by chance: those are thrown away here,
    unseen, and another is made. No limit on the tries: most candidates pass under any options."""
    while True:
        candidate = secrets.token_urlsafe(24)
        while len(candidate) < rules["min_length"]:   # (32 characters; an administrator may ask for up to 128)
            candidate += secrets.token_urlsafe(24)
        try:
            check_new_password(candidate, rules)
            return candidate
        except ApiError as e:
            if e.status != 400:   # (not this candidate's fault: the common-password list is missing)
                raise
