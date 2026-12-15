"""The password policy (finding 87, Mike's ruling): one check for every new password, whether a
person is created or a password is changed or reset.

  1. At least 12 characters.
  2. Not a common password: the candidate (trimmed, any case) must not be in the bundled list,
     common_passwords.txt, beside this file.
  3. No composition rules (no forced symbols, digits or case mixes).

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
import threading

from .store import ApiError

MIN_LENGTH = 12
LIST_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "common_passwords.txt")
TOO_SHORT = "Passwords need at least 12 characters"
TOO_COMMON = "That password is too common; choose another."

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


def check_new_password(password):
    """The one check every new password goes through (creating a person, changing or resetting a
    password). Raises ApiError with the reason; returns None when the password may be used."""
    if not isinstance(password, str) or len(password) < MIN_LENGTH:
        raise ApiError(TOO_SHORT, field="password")
    if is_common(password):
        raise ApiError(TOO_COMMON, field="password")
